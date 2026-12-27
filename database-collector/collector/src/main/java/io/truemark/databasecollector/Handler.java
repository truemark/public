package io.truemark.databasecollector;

import com.amazonaws.services.lambda.runtime.Context;
import com.amazonaws.services.lambda.runtime.RequestHandler;
import java.sql.Driver;
import java.sql.DriverManager;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import org.crac.Core;
import org.crac.Resource;
import software.amazon.awssdk.auth.credentials.DefaultCredentialsProvider;
import software.amazon.awssdk.core.client.config.ClientOverrideConfiguration;
import software.amazon.awssdk.http.urlconnection.UrlConnectionHttpClient;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.rds.RdsUtilities;
import software.amazon.awssdk.services.secretsmanager.SecretsManagerClient;
import software.amazon.awssdk.services.ssm.SsmClient;
import software.amazon.awssdk.services.ssm.model.GetParametersByPathResponse;
import software.amazon.awssdk.services.ssm.model.Parameter;

/**
 * Lambda entry point. One invocation collects metrics from one database; see {@link TargetResolver}
 * for the event it expects.
 *
 * <p>The function runs with SnapStart, so everything that is expensive and safe to share is done
 * before the snapshot is taken (see {@link #beforeCheckpoint}). Network connections and secrets
 * must not be captured in the snapshot.
 *
 * <p>Environment: {@code METRICS_NAMESPACE}; {@code QUERY_SET_PARAMETER_PATH} enables custom
 * queries from SSM Parameter Store.
 */
public class Handler implements RequestHandler<Map<String, Object>, Collector.Result>, Resource {
  private static final Duration SECRET_TTL = Duration.ofMinutes(5);
  private static final Duration AWS_ATTEMPT_TIMEOUT = Duration.ofSeconds(4);
  private static final Duration AWS_CALL_TIMEOUT = Duration.ofSeconds(10);
  private static final Duration CONNECTION_IDLE_TIMEOUT = Duration.ofMinutes(5);
  private static final int MAX_CONNECTIONS = 20;
  private static final int MAX_SECRETS = 20;
  private static final int QUERY_TIMEOUT_SECONDS = 10;
  private static final int MAX_ROWS = 100;
  private static final Duration QUERY_SET_TTL = Duration.ofMinutes(5);
  private static final Duration QUERY_SET_FAILURE_TTL = Duration.ofMinutes(1);

  /** Most targets whose custom queries are cached at once. */
  private static final int MAX_QUERY_SET_TARGETS = 50;

  static {
    TrustStore.install();
  }

  private final Map<Engine, List<QueryDefinition>> builtInQueries = new EnumMap<>(Engine.class);
  private final CachingSecretSource secrets;
  private final ConnectionCache connections;
  private final QuerySets querySets;
  private final Collector collector;

  public Handler() {
    Clock clock = Clock.systemUTC();
    Region region = Region.of(System.getenv("AWS_REGION"));
    DefaultCredentialsProvider awsCredentials = DefaultCredentialsProvider.builder().build();

    SecretsManagerClient secretsManager =
        SecretsManagerClient.builder()
            .region(region)
            .credentialsProvider(awsCredentials)
            .httpClient(UrlConnectionHttpClient.create())
            .overrideConfiguration(Handler::timeouts)
            .build();
    secrets =
        new CachingSecretSource(
            id -> secretsManager.getSecretValue(r -> r.secretId(id)).secretString(),
            SECRET_TTL,
            MAX_SECRETS,
            clock);

    RdsUtilities rds =
        RdsUtilities.builder().region(region).credentialsProvider(awsCredentials).build();
    TokenSource tokens =
        (host, port, username) ->
            rds.generateAuthenticationToken(r -> r.hostname(host).port(port).username(username));

    QuerySets.Fetcher fetcher = null;
    String parameterPath = blankToNull(System.getenv("QUERY_SET_PARAMETER_PATH"));
    if (parameterPath != null) {
      String prefix = parameterPath.endsWith("/") ? parameterPath : parameterPath + "/";
      SsmClient ssm =
          SsmClient.builder()
              .region(region)
              .credentialsProvider(awsCredentials)
              .httpClient(UrlConnectionHttpClient.create())
              .overrideConfiguration(Handler::timeouts)
              .build();
      fetcher =
          (targetId, limit, budget) ->
              fetchFromSsm(ssm, prefix + QuerySets.pathSegment(targetId), limit, budget);
    }
    querySets =
        new QuerySets(fetcher, QUERY_SET_TTL, QUERY_SET_FAILURE_TTL, MAX_QUERY_SET_TARGETS, clock);

    for (Engine engine : Engine.values()) {
      builtInQueries.put(engine, QueryLoader.builtIn(engine));
    }
    connections =
        new ConnectionCache(ConnectionCache::open, CONNECTION_IDLE_TIMEOUT, MAX_CONNECTIONS, clock);
    collector =
        new Collector(
            new TargetResolver(secrets, tokens),
            connections,
            new QueryRunner(MAX_ROWS),
            QUERY_TIMEOUT_SECONDS,
            builtInQueries::get,
            querySets,
            new Emf(System.getenv("METRICS_NAMESPACE"), System.out::println),
            new Log(System.out::println),
            clock,
            secrets::invalidate);

    Core.getGlobalContext().register(this);
  }

  @Override
  public Collector.Result handleRequest(Map<String, Object> event, Context context) {
    TrustStore.install();
    return collector.collect(
        event, System.currentTimeMillis() + context.getRemainingTimeInMillis());
  }

  @Override
  public void beforeCheckpoint(org.crac.Context<? extends Resource> context) {
    // Forces every bundled JDBC driver to load and register so that work is captured in the
    // snapshot instead of being paid for on the first request.
    driverClassNames();
    connections.closeAll();
    secrets.clear();
    querySets.clear();
  }

  @Override
  public void afterRestore(org.crac.Context<? extends Resource> context) {
    // Connections and secrets are re-established on demand.
  }

  /**
   * Without a route to the service the default timeouts and retries would outlast the invocation;
   * fail well inside it instead.
   */
  private static void timeouts(ClientOverrideConfiguration.Builder config) {
    config.apiCallAttemptTimeout(AWS_ATTEMPT_TIMEOUT).apiCallTimeout(AWS_CALL_TIMEOUT);
  }

  /**
   * Reads every parameter under a path, at any depth, naming each relative to the path.
   *
   * @param budget time for all pages together, further limited to {@link #AWS_CALL_TIMEOUT} so that
   *     slow reads leave time for the queries
   */
  static List<QuerySets.Parameter> fetchFromSsm(
      SsmClient ssm, String path, int limit, Duration budget) {
    long deadline = System.nanoTime() + min(budget, AWS_CALL_TIMEOUT).toNanos();
    List<QuerySets.Parameter> parameters = new ArrayList<>();
    String nextToken = null;
    do {
      String token = nextToken;
      Duration remaining = Duration.ofNanos(deadline - System.nanoTime());
      if (!remaining.isPositive()) {
        throw new IllegalStateException("Out of time");
      }
      GetParametersByPathResponse page =
          ssm.getParametersByPath(r ->
              r.path(path)
                  .recursive(true)
                  .withDecryption(true)
                  .maxResults(10)
                  .nextToken(token)
                  .overrideConfiguration(o ->
                      o.apiCallTimeout(remaining)
                          .apiCallAttemptTimeout(min(remaining, AWS_ATTEMPT_TIMEOUT))));
      for (Parameter parameter : page.parameters()) {
        parameters.add(
            new QuerySets.Parameter(
                parameter.name().substring(path.length() + 1), parameter.value()));
        if (parameters.size() >= limit) {
          return parameters;
        }
      }
      nextToken = page.nextToken();
    } while (nextToken != null);
    return parameters;
  }

  private static Duration min(Duration a, Duration b) {
    return a.compareTo(b) < 0 ? a : b;
  }

  private static String blankToNull(String value) {
    return value == null || value.isBlank() ? null : value.trim();
  }

  /** Returns the class names of every JDBC driver found on the classpath. */
  static List<String> driverClassNames() {
    return DriverManager.drivers().map(Driver::getClass).map(Class::getName).sorted().toList();
  }
}
