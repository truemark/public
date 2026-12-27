package io.truemark.databasecollector;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.SQLTimeoutException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Runs the collector against an in-memory H2 database standing in for a real engine. */
class CollectorTest {
  private static final ObjectMapper MAPPER = new ObjectMapper();
  private static final Map<String, Object> EVENT =
      Map.of("id", "db1", "engine", "postgres", "host", "localhost", "username", "sa");

  private final List<String> lines = new ArrayList<>();
  private final List<String> loginFailures = new ArrayList<>();
  private int opened;

  // An epoch minute divisible by every interval used below.
  private static final Clock CLOCK =
      Clock.fixed(Instant.ofEpochSecond(60 * 60 * 24), ZoneOffset.UTC);
  private static final long DEADLINE = CLOCK.millis() + 50_000;

  private SecretSource secrets = id -> "{\"password\":\"p\"}";
  private QuerySets querySets = QuerySets.none(CLOCK);

  private Collector collector(String namespace, ConnectionCache.Opener opener, String queries) {
    return collector(namespace, opener, queries, CLOCK, new QueryRunner(100));
  }

  private Collector collector(
      ConnectionCache.Opener opener, String queries, Clock clock, QueryRunner runner) {
    return collector("Test", opener, queries, clock, runner);
  }

  private Collector collector(
      String namespace,
      ConnectionCache.Opener opener,
      String queries,
      Clock clock,
      QueryRunner runner) {
    return new Collector(
        new TargetResolver(id -> secrets.get(id), (host, port, username) -> "token"),
        new ConnectionCache(opener, Duration.ofMinutes(5), 2, clock),
        runner,
        5,
        engine -> QueryLoader.parse(queries),
        querySets,
        new Emf(namespace, lines::add),
        new Log(lines::add),
        clock,
        loginFailures::add);
  }

  private ConnectionCache.Opener h2() {
    return (target, credentials) -> {
      opened++;
      return DriverManager.getConnection("jdbc:h2:mem:" + target.id() + ";DB_CLOSE_DELAY=-1");
    };
  }

  private List<JsonNode> json() throws Exception {
    List<JsonNode> nodes = new ArrayList<>();
    for (String line : lines) {
      nodes.add(MAPPER.readTree(line));
    }
    return nodes;
  }

  private static final String QUERIES =
      """
      - name: by_state
        sql: |
          SELECT * FROM (VALUES ('active', 3, 1.5), ('idle', 7, CAST(NULL AS DOUBLE))) AS t("State", n, secs)
        dimensions: [State]
        metrics:
          - {column: n, name: Sessions, unit: Count}
          - {column: secs, name: Age, unit: Seconds}
      - name: skipped
        interval: 7
        sql: SELECT 1 AS n
        metrics:
          - {column: n, name: Skipped}
      """;

  @Test
  void writesOneEmbeddedMetricLinePerRow() throws Exception {
    Collector.Result result = collector("Test", h2(), QUERIES).collect(EVENT, DEADLINE);

    assertEquals(new Collector.Result("db1", true, 1, 0), result);
    List<JsonNode> out = json();
    assertEquals(3, out.size());

    JsonNode active = out.get(0);
    assertEquals("db1", active.get("Target").asText());
    assertEquals("postgresql", active.get("Engine").asText());
    assertEquals("by_state", active.get("Query").asText());
    assertEquals("active", active.get("State").asText());
    assertEquals(3, active.get("Sessions").asInt());
    assertEquals(1.5, active.get("Age").asDouble());
    JsonNode directive = active.get("_aws").get("CloudWatchMetrics").get(0);
    assertEquals("Test", directive.get("Namespace").asText());
    assertEquals("[[\"Target\",\"State\"]]", directive.get("Dimensions").toString());
    assertEquals(2, directive.get("Metrics").size());

    // A NULL column is neither written nor declared as a metric.
    JsonNode idle = out.get(1);
    assertFalse(idle.has("Age"));
    assertEquals(1, idle.get("_aws").get("CloudWatchMetrics").get(0).get("Metrics").size());

    JsonNode self = out.get(2);
    assertEquals("collector", self.get("Query").asText());
    assertEquals(1, self.get("Up").asInt());
    assertEquals(0, self.get("QueryErrors").asInt());
    assertTrue(self.has("ConnectMillis"));
  }

  @Test
  void writesPlainJsonWithoutNamespace() throws Exception {
    collector("", h2(), QUERIES).collect(EVENT, DEADLINE);

    for (JsonNode line : json()) {
      assertFalse(line.has("_aws"));
      assertTrue(line.has("timestamp"));
    }
  }

  @Test
  void reusesTheConnectionBetweenCollections() {
    Collector collector = collector("Test", h2(), QUERIES);

    collector.collect(EVENT, DEADLINE);
    collector.collect(EVENT, DEADLINE);

    assertEquals(1, opened);
  }

  /** A runner whose queries all fail with the given exception. */
  private static QueryRunner failingWith(SQLException e) {
    return new QueryRunner(100) {
      @Override
      public Result run(Connection connection, QueryDefinition query, int timeoutSeconds)
          throws SQLException {
        throw e;
      }
    };
  }

  private static final Map<String, Object> SECRET_EVENT =
      Map.of("id", "db1", "engine", "mysql", "host", "h", "secretId", "s1", "username", "u");

  private static ConnectionCache.Opener failingOpener(Exception e) {
    return (target, credentials) -> {
      if (e instanceof SQLException sql) {
        throw sql;
      }
      throw (RuntimeException) e;
    };
  }

  @Test
  void reportsDownWhenConnectionFails() throws Exception {
    ConnectionCache.Opener failing =
        (target, credentials) -> {
          throw new SQLException("Connection refused");
        };
    Map<String, Object> event =
        Map.of("id", "db1", "engine", "mysql", "host", "h", "secretId", "s1", "username", "u");

    Collector.Result result = collector("Test", failing, QUERIES).collect(event, DEADLINE);

    assertEquals(new Collector.Result("db1", false, 0, 0), result);
    List<JsonNode> out = json();
    assertEquals("ERROR", out.get(0).get("level").asText());
    assertEquals("Connection refused", out.get(0).get("error").asText());
    assertEquals(0, out.get(1).get("Up").asInt());
    // A database that is down says nothing about the secret, so it stays cached.
    assertEquals(List.of(), loginFailures);
  }

  @Test
  void invalidatesSecretWhenLoginIsRejected() {
    SQLException denied = new SQLException("Access denied for user 'u'", "28000", 1045);

    collector("Test", failingOpener(denied), QUERIES).collect(SECRET_EVENT, DEADLINE);

    assertEquals(List.of("s1"), loginFailures);
  }

  @Test
  void findsLoginRejectionInTheCauseChain() {
    SQLException rejected = new SQLException("password authentication failed", "28P01");

    collector("Test", failingOpener(new IllegalStateException("wrapped", rejected)), QUERIES)
        .collect(SECRET_EVENT, DEADLINE);

    assertEquals(List.of("s1"), loginFailures);
  }

  @Test
  void keepsSecretWhenConnectionIsRefused() {
    SQLException refused = new SQLException("Connection refused", "08001");

    collector("Test", failingOpener(refused), QUERIES).collect(SECRET_EVENT, DEADLINE);

    assertEquals(List.of(), loginFailures);
  }

  @Test
  void skipsQueriesWhenOutOfTimeButStillReports() throws Exception {
    Collector.Result result =
        collector("Test", h2(), QUERIES).collect(EVENT, CLOCK.millis() + 1_000);

    assertEquals(new Collector.Result("db1", true, 0, 1), result);
    List<JsonNode> out = json();
    assertEquals("Query skipped", out.get(0).get("message").asText());
    assertEquals("OutOfTime", out.get(1).get("ErrorType").asText());
    assertEquals("by_state", out.get(1).get("Query").asText());
    assertEquals(1, out.get(2).get("Up").asInt());
    assertEquals(1, out.get(2).get("QueryErrors").asInt());
  }

  @Test
  void reportsDownWhenSecretCannotBeRead() throws Exception {
    secrets =
        id -> {
          throw new IllegalStateException("Read timed out");
        };

    Collector.Result result =
        collector("Test", h2(), QUERIES).collect(Map.of("id", "db1", "secretId", "s1"), DEADLINE);

    assertEquals(new Collector.Result("db1", false, 0, 0), result);
    List<JsonNode> out = json();
    assertEquals("Secret unavailable", out.get(0).get("message").asText());
    assertEquals("ERROR", out.get(0).get("level").asText());
    assertEquals("db1", out.get(1).get("Target").asText());
    assertEquals(0, out.get(1).get("Up").asInt());
    assertFalse(out.get(1).has("Engine"));
  }

  @Test
  void countsFailedQueriesAndKeepsGoing() throws Exception {
    String queries =
        """
        - name: broken
          sql: SELECT * FROM missing_table
          metrics:
            - {column: n, name: Broken}
        - name: ok
          sql: SELECT 5 AS n
          metrics:
            - {column: n, name: Ok}
        """;
    Collector collector = collector("Test", h2(), queries);

    Collector.Result result = collector.collect(EVENT, DEADLINE);

    assertEquals(new Collector.Result("db1", true, 1, 1), result);
    List<JsonNode> out = json();
    assertEquals("broken", out.get(0).get("Query").asText());
    assertEquals("ERROR", out.get(0).get("level").asText());
    assertTrue(out.get(0).has("ErrorType"));
    assertEquals("broken", out.get(1).get("Query").asText());
    assertEquals(1, out.get(1).get("QueryError").asInt());
    assertEquals(5, out.get(2).get("Ok").asInt());
    assertEquals(1, out.get(3).get("QueryErrors").asInt());

    // A query that fails on its own, here a missing table, does not cost a reconnect.
    collector.collect(EVENT, DEADLINE);
    assertEquals(1, opened);
  }

  @Test
  void discardsConnectionAfterConnectionException() {
    Collector collector =
        collector(h2(), QUERIES, CLOCK, failingWith(new SQLException("Connection reset", "08S01")));

    collector.collect(EVENT, DEADLINE);
    collector.collect(EVENT, DEADLINE);

    assertEquals(2, opened);
  }

  @Test
  void discardsConnectionAfterTimeout() {
    Collector collector =
        collector(h2(), QUERIES, CLOCK, failingWith(new SQLTimeoutException("Query timed out")));

    collector.collect(EVENT, DEADLINE);
    collector.collect(EVENT, DEADLINE);

    assertEquals(2, opened);
  }

  @Test
  void roundsToTheNearestMinuteWithoutAScheduledTime() {
    // Epoch minute 1442 is divisible by 7, so the "skipped" query is due in it and not after it.
    Clock due = Clock.offset(CLOCK, Duration.ofMinutes(2));
    Clock early = Clock.offset(due, Duration.ofSeconds(-1));
    Clock late = Clock.offset(due, Duration.ofSeconds(31));

    Collector.Result invokedEarly =
        collector(h2(), QUERIES, early, new QueryRunner(100))
            .collect(EVENT, early.millis() + 50_000);
    Collector.Result invokedLate =
        collector(h2(), QUERIES, late, new QueryRunner(100)).collect(EVENT, late.millis() + 50_000);

    assertEquals(2, invokedEarly.queries());
    assertEquals(1, invokedLate.queries());
  }

  @Test
  void picksDueQueriesByTheScheduledTime() {
    // Epoch minute 1442 is the one the "skipped" query is due in, however late the invocation is.
    Clock due = Clock.offset(CLOCK, Duration.ofMinutes(2));
    Clock late = Clock.offset(due, Duration.ofSeconds(59));
    Map<String, Object> event = new HashMap<>(EVENT);

    event.put("scheduledTime", due.instant().toString());
    assertEquals(
        2,
        collector(h2(), QUERIES, late, new QueryRunner(100))
            .collect(event, late.millis() + 50_000)
            .queries());

    event.put("scheduledTime", CLOCK.instant().plusSeconds(60).toString());
    assertEquals(
        1,
        collector(h2(), QUERIES, due, new QueryRunner(100))
            .collect(event, due.millis() + 50_000)
            .queries());
  }

  @Test
  void rejectsAnInvalidScheduledTime() {
    Map<String, Object> event = new HashMap<>(EVENT);
    event.put("scheduledTime", "yesterday");

    assertThrows(
        IllegalArgumentException.class,
        () -> collector("Test", h2(), QUERIES).collect(event, DEADLINE));
  }

  @Test
  void runsCustomQueriesKeptForTheTarget() throws Exception {
    List<String> asked = new ArrayList<>();
    querySets =
        new QuerySets(
            (targetId, limit, budget) -> {
              asked.add(targetId + " " + budget.toSeconds());
              return List.of(
                  new QuerySets.Parameter(
                      "orders",
                      """
                      - name: every_minute
                        sql: SELECT 7 AS n
                        metrics: [{column: n, name: Seven}]
                      - name: not_due
                        interval: 7m
                        sql: SELECT 8 AS n
                        metrics: [{column: n, name: Eight}]
                      """));
            },
            Duration.ofMinutes(5),
            Duration.ofMinutes(1),
            10,
            CLOCK);

    // Epoch minute 1440 is not divisible by 7, so only the first custom query is due.
    Collector.Result result = collector("Test", h2(), QUERIES).collect(EVENT, DEADLINE);

    assertEquals(List.of("db1 48"), asked);
    assertEquals(new Collector.Result("db1", true, 2, 0), result);
    JsonNode custom = json().stream().filter(line -> line.has("Seven")).findFirst().orElseThrow();
    assertEquals("orders/every_minute", custom.get("Query").asText());
    assertFalse(lines.stream().anyMatch(line -> line.contains("Eight")));
  }

  private List<JsonNode> queryErrors() throws Exception {
    return json().stream().filter(line -> line.has("QueryError")).toList();
  }

  @Test
  void reportsEachBrokenCustomQueryAsAMetricAndKeepsGoing() throws Exception {
    querySets =
        new QuerySets(
            (targetId, limit, budget) ->
                List.of(
                    new QuerySets.Parameter(
                        "orders",
                        """
                        - name: invalid
                          sql: SELECT 1 AS n
                        - name: missing_table
                          sql: SELECT n FROM missing_table
                          metrics: [{column: n, name: Missing}]
                        - name: wrong_column
                          sql: SELECT 1 AS m
                          metrics: [{column: n, name: Wrong}]
                        - name: works
                          sql: SELECT 9 AS n
                          metrics: [{column: n, name: Nine}]
                        """)),
            Duration.ofMinutes(5),
            Duration.ofMinutes(1),
            10,
            CLOCK);

    Collector.Result result = collector("Test", h2(), QUERIES).collect(EVENT, DEADLINE);

    assertEquals(new Collector.Result("db1", true, 2, 3), result);
    assertTrue(lines.stream().anyMatch(line -> line.contains("\"Nine\":9")));
    List<String> errors =
        queryErrors().stream()
            .map(line -> line.get("Query").asText() + " " + line.get("ErrorType").asText())
            .toList();
    assertEquals(
        List.of(
            "orders/invalid InvalidDefinition",
            // H2 has SQLStates of its own; QueryErrorTypeTest covers the real engines'.
            "orders/missing_table Other",
            "orders/wrong_column MissingColumn"),
        errors);
    JsonNode directive = queryErrors().getFirst().get("_aws").get("CloudWatchMetrics").get(0);
    assertEquals("[[\"Target\",\"Query\",\"ErrorType\"]]", directive.get("Dimensions").toString());
    assertEquals(1, queryErrors().getFirst().get("QueryError").asInt());

    JsonNode log =
        json().stream()
            .filter(line -> "orders/missing_table".equals(line.path("Query").asText()))
            .filter(line -> "ERROR".equals(line.path("level").asText()))
            .findFirst()
            .orElseThrow();
    assertTrue(log.has("sqlState"));
    assertTrue(log.has("vendorCode"));
    assertEquals(3, json().getLast().get("QueryErrors").asInt());
  }

  @Test
  void reportsUnreadableParametersAndKeepsGoing() throws Exception {
    querySets =
        new QuerySets(
            (targetId, limit, budget) -> {
              throw new IllegalStateException("AccessDeniedException");
            },
            Duration.ofMinutes(5),
            Duration.ofMinutes(1),
            10,
            CLOCK);

    Collector.Result result = collector("Test", h2(), QUERIES).collect(EVENT, DEADLINE);

    assertEquals(new Collector.Result("db1", true, 1, 1), result);
    JsonNode error = queryErrors().getFirst();
    assertEquals(QuerySets.ALL, error.get("Query").asText());
    assertEquals("ParameterUnavailable", error.get("ErrorType").asText());
  }

  @Test
  void warnsWhenResultIsTruncated() throws Exception {
    collector(h2(), QUERIES, CLOCK, new QueryRunner(1)).collect(EVENT, DEADLINE);

    List<JsonNode> out = json();
    assertEquals("active", out.get(0).get("State").asText());
    JsonNode warning = out.get(1);
    assertEquals("WARN", warning.get("level").asText());
    assertEquals("Query result truncated", warning.get("message").asText());
    assertEquals("db1", warning.get("Target").asText());
    assertEquals("postgresql", warning.get("Engine").asText());
    assertEquals("by_state", warning.get("Query").asText());
    assertEquals(1, warning.get("limit").asInt());
  }
}
