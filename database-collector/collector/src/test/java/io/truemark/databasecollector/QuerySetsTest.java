package io.truemark.databasecollector;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class QuerySetsTest {
  private static final Duration BUDGET = Duration.ofSeconds(30);

  private static final String LIST =
      """
      - name: q
        interval: 15m
        sql: SELECT 1 AS n
        metrics: [{column: n, name: N}]
      - name: r
        sql: SELECT 2 AS n
        metrics: [{column: n, name: R}]
      """;

  private static final String SINGLE =
      """
      sql: SELECT 1 AS n
      metrics: [{column: n, name: N}]
      """;

  /** A clock whose time the test moves forward. */
  private static final class MutableClock extends Clock {
    private Instant now = Instant.EPOCH;

    @Override
    public Instant instant() {
      return now;
    }

    @Override
    public ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    @Override
    public Clock withZone(ZoneId zone) {
      return this;
    }

    void advance(Duration duration) {
      now = now.plus(duration);
    }
  }

  private final MutableClock clock = new MutableClock();
  private final AtomicInteger fetches = new AtomicInteger();

  private QuerySets sets(QuerySets.Fetcher fetcher) {
    return new QuerySets(fetcher, Duration.ofMinutes(5), Duration.ofMinutes(1), 10, clock);
  }

  private static QuerySets.Fetcher serving(QuerySets.Parameter... parameters) {
    return (targetId, limit, budget) -> List.of(parameters);
  }

  private static QuerySets.Parameter parameter(String name, String value) {
    return new QuerySets.Parameter(name, value);
  }

  private static List<String> names(QuerySets.Loaded loaded) {
    return loaded.queries().stream().map(QueryDefinition::name).toList();
  }

  @Test
  void readsEveryParameterInNameOrder() {
    QuerySets.Loaded loaded =
        sets(serving(parameter("team/orders", LIST), parameter("backlog", SINGLE)))
            .get("db1", BUDGET);

    assertEquals(List.of("backlog", "team/orders/q", "team/orders/r"), names(loaded));
    assertEquals(15, loaded.queries().get(1).interval());
    assertEquals(List.of(), loaded.problems());
  }

  @Test
  void namesASingleQueryAfterItsParameterUnlessItHasAName() {
    QuerySets.Loaded loaded =
        sets(serving(parameter("p", "name: own\n" + SINGLE))).get("db1", BUDGET);

    assertEquals(List.of("p/own"), names(loaded));
  }

  @Test
  void asksForTheTargetsOwnParameters() {
    List<String> asked = new ArrayList<>();
    sets(
            (targetId, limit, budget) -> {
              asked.add(targetId + " " + limit + " " + budget.toSeconds());
              return List.of();
            })
        .get("orders-db", BUDGET);

    assertEquals(List.of("orders-db " + (QuerySets.MAX_PARAMETERS + 1) + " 30"), asked);
  }

  @Test
  void hasNoQueriesWithoutAFetcher() {
    assertEquals(QuerySets.Loaded.EMPTY, QuerySets.none(clock).get("db1", BUDGET));
  }

  @Test
  void escapesTargetIdsIntoOnePathSegment() {
    assertEquals("orders-db_1", QuerySets.pathSegment("orders-db_1"));
    assertEquals("prod.2Forders", QuerySets.pathSegment("prod/orders"));
    // The escape character is itself escaped, so no two IDs share a segment.
    assertEquals("prod.2E2Forders", QuerySets.pathSegment("prod.2Forders"));
    assertEquals("rds.21db.C3.A9", QuerySets.pathSegment("rds!db\u00e9"));
  }

  @Test
  void reportsEachInvalidQueryAndKeepsTheRest() {
    QuerySets.Loaded loaded =
        sets(serving(
                parameter(
                    "mixed",
                    """
                    - name: good
                      sql: SELECT 1 AS n
                      metrics: [{column: n, name: N}]
                    - name: no_metrics
                      sql: SELECT 1
                    - sql: SELECT 1 AS n
                      metrics: [{column: n, name: N}]
                    - just text
                    - name: bad_interval
                      interval: often
                      sql: SELECT 1 AS n
                      metrics: [{column: n, name: N}]
                    """),
                parameter("yaml", "- [unclosed"),
                parameter("scalar", "hello"),
                parameter("extra", "unknown: 1\n" + SINGLE)))
            .get("db1", BUDGET);

    assertEquals(List.of("mixed/good"), names(loaded));
    List<String> problems =
        loaded.problems().stream().map(p -> p.query() + " " + p.type().label()).toList();
    assertEquals(
        List.of(
            "extra InvalidDefinition",
            "mixed/no_metrics InvalidDefinition",
            "mixed/#3 InvalidDefinition",
            "mixed/#4 InvalidDefinition",
            "mixed/bad_interval InvalidDefinition",
            "scalar InvalidDefinition",
            "yaml InvalidDefinition"),
        problems);
    assertTrue(
        loaded.problems().get(1).error().getMessage().contains("needs at least one metric"),
        loaded.problems().get(1).error().getMessage());
    assertTrue(loaded.problems().get(4).error().getMessage().contains("Invalid interval"));
  }

  @Test
  void reportsDuplicateNames() {
    QuerySets.Loaded loaded =
        sets(serving(parameter("p", LIST.replace("name: r", "name: q")))).get("db1", BUDGET);

    assertEquals(List.of("p/q"), names(loaded));
    assertEquals("p/q", loaded.problems().getFirst().query());
  }

  @Test
  void reportsParametersBeyondTheLimit() {
    List<QuerySets.Parameter> many = new ArrayList<>();
    for (int i = 0; i <= QuerySets.MAX_PARAMETERS; i++) {
      many.add(parameter(String.format("p%03d", i), SINGLE));
    }
    QuerySets.Loaded loaded = sets((targetId, limit, budget) -> many).get("db1", BUDGET);

    assertEquals(QuerySets.MAX_PARAMETERS, loaded.queries().size());
    assertEquals(QueryErrorType.LIMIT_EXCEEDED, loaded.problems().getFirst().type());
    assertEquals(QuerySets.ALL, loaded.problems().getFirst().query());
  }

  @Test
  void cachesUntilTheTtlExpires() {
    QuerySets sets =
        sets((targetId, limit, budget) -> {
          fetches.incrementAndGet();
          return List.of(parameter("p", SINGLE));
        });

    sets.get("db1", BUDGET);
    clock.advance(Duration.ofMinutes(4));
    sets.get("db1", BUDGET);
    assertEquals(1, fetches.get());

    clock.advance(Duration.ofMinutes(1));
    sets.get("db1", BUDGET);
    assertEquals(2, fetches.get());
  }

  @Test
  void reportsAFailedReadAndRemembersItForAShorterTime() {
    QuerySets sets =
        sets((targetId, limit, budget) -> {
          fetches.incrementAndGet();
          throw new IllegalStateException("Access denied");
        });

    QuerySets.Loaded loaded = sets.get("db1", BUDGET);
    assertEquals(List.of(), loaded.queries());
    QuerySets.Problem problem = loaded.problems().getFirst();
    assertEquals(QuerySets.ALL, problem.query());
    assertEquals(QueryErrorType.PARAMETER_UNAVAILABLE, problem.type());
    assertTrue(problem.error().getMessage().contains("Access denied"));
    sets.get("db1", BUDGET);
    assertEquals(1, fetches.get());

    clock.advance(Duration.ofMinutes(1));
    sets.get("db1", BUDGET);
    assertEquals(2, fetches.get());
  }

  @Test
  void holdsAtMostMaxEntries() {
    QuerySets sets =
        new QuerySets(
            (targetId, limit, budget) -> {
              fetches.incrementAndGet();
              return List.of();
            },
            Duration.ofMinutes(5),
            Duration.ofMinutes(1),
            1,
            clock);

    sets.get("a", BUDGET);
    sets.get("b", BUDGET);
    sets.get("a", BUDGET);

    assertEquals(3, fetches.get());
  }
}
