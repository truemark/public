package io.truemark.databasecollector;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.dataformat.yaml.YAMLFactory;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Custom queries kept in SSM Parameter Store, under {@code <path>/<target id>/}, with the ID
 * escaped by {@link #pathSegment}.
 *
 * <p>Every parameter under a target's path, at any depth, is read. A parameter holds either one
 * query (a YAML mapping) or a list of them, in the same format as the built-in queries. A query is
 * identified as {@code <parameter>/<name>}, where {@code <parameter>} is the parameter name
 * relative to the target's path; a parameter holding one query may leave out {@code name} and is
 * then identified by the parameter name alone.
 *
 * <p>A query that is not valid is reported as a {@link Problem} under its own identifier; it does
 * not stop the other queries. Parameters are cached so that a database collected every minute does
 * not read them every minute. A read that failed is remembered for a shorter time, so a fix is
 * picked up quickly without every collection paying for a failing call.
 */
public class QuerySets {
  /** One parameter, named relative to the target's path. */
  public record Parameter(String name, String value) {}

  /** Lists the parameters under a target's path. */
  @FunctionalInterface
  public interface Fetcher {
    /**
     * @param limit return at most this many parameters; more are not needed
     * @param budget how long the whole read may take; it fails when it needs longer
     */
    List<Parameter> fetch(String targetId, int limit, Duration budget);
  }

  /** A custom query, or a set of them, that cannot be run. */
  public record Problem(String query, QueryErrorType type, RuntimeException error) {}

  /** The custom queries of one target. */
  public record Loaded(List<QueryDefinition> queries, List<Problem> problems) {
    static final Loaded EMPTY = new Loaded(List.of(), List.of());
  }

  /** Identifies problems that are not about one parameter. */
  static final String ALL = "query-sets";

  /** Most parameters read for one target. */
  static final int MAX_PARAMETERS = 50;

  /** Most queries run for one target. */
  static final int MAX_QUERIES = 100;

  private static final ObjectMapper YAML = new ObjectMapper(new YAMLFactory());

  private record Entry(Loaded loaded, Instant expires) {}

  private final Fetcher fetcher;
  private final Duration ttl;
  private final Duration failureTtl;
  private final int maxEntries;
  private final Clock clock;
  private final Map<String, Entry> entries = new ConcurrentHashMap<>();

  /**
   * @param fetcher reads parameters, or null when custom queries are not configured
   * @param ttl how long parameters are used before they are read again
   * @param failureTtl how long a failed read is reported without trying again
   * @param maxEntries most targets held at once; the one that expires first makes room
   */
  public QuerySets(
      Fetcher fetcher, Duration ttl, Duration failureTtl, int maxEntries, Clock clock) {
    this.fetcher = fetcher;
    this.ttl = ttl;
    this.failureTtl = failureTtl;
    this.maxEntries = maxEntries;
    this.clock = clock;
  }

  /**
   * Turns a target ID into one segment of a parameter name: every byte other than a letter, digit,
   * {@code _} or {@code -} becomes {@code .} and two hex digits. A secret name can contain slashes,
   * and used as is, {@code prod} would also be given the queries of {@code prod/orders}.
   */
  static String pathSegment(String targetId) {
    StringBuilder segment = new StringBuilder();
    for (byte b : targetId.getBytes(StandardCharsets.UTF_8)) {
      char c = (char) (b & 0xff);
      if ((c >= 'a' && c <= 'z')
          || (c >= 'A' && c <= 'Z')
          || (c >= '0' && c <= '9')
          || c == '_'
          || c == '-') {
        segment.append(c);
      } else {
        segment.append(String.format(".%02X", (int) c));
      }
    }
    return segment.toString();
  }

  /** No custom queries for any target. */
  public static QuerySets none(Clock clock) {
    return new QuerySets(null, Duration.ZERO, Duration.ZERO, 0, clock);
  }

  /**
   * Returns the custom queries of a target, and those that cannot be run.
   *
   * @param budget how long reading them may take when they are not cached
   */
  public Loaded get(String targetId, Duration budget) {
    if (fetcher == null) {
      return Loaded.EMPTY;
    }
    Instant now = clock.instant();
    entries.values().removeIf(entry -> !entry.expires().isAfter(now));
    Entry entry = entries.get(targetId);
    if (entry == null) {
      entry = load(targetId, now, budget);
      if (maxEntries > 0) {
        if (entries.size() >= maxEntries) {
          entries.entrySet().stream()
              .min(Map.Entry.comparingByValue(Comparator.comparing(Entry::expires)))
              .map(Map.Entry::getKey)
              .ifPresent(entries::remove);
        }
        entries.put(targetId, entry);
      }
    }
    return entry.loaded();
  }

  private Entry load(String targetId, Instant now, Duration budget) {
    List<Parameter> parameters;
    try {
      parameters = new ArrayList<>(fetcher.fetch(targetId, MAX_PARAMETERS + 1, budget));
    } catch (RuntimeException e) {
      Problem problem =
          new Problem(
              ALL,
              QueryErrorType.PARAMETER_UNAVAILABLE,
              new IllegalStateException("Parameters could not be read: " + e.getMessage(), e));
      return new Entry(new Loaded(List.of(), List.of(problem)), now.plus(failureTtl));
    }
    return new Entry(parse(parameters), now.plus(ttl));
  }

  /** Parses parameters into queries, in parameter name order. */
  static Loaded parse(List<Parameter> parameters) {
    List<Parameter> sorted = new ArrayList<>(parameters);
    sorted.sort(Comparator.comparing(Parameter::name));
    List<QueryDefinition> queries = new ArrayList<>();
    List<Problem> problems = new ArrayList<>();
    if (sorted.size() > MAX_PARAMETERS) {
      sorted = sorted.subList(0, MAX_PARAMETERS);
      problems.add(
          limit("More than " + MAX_PARAMETERS + " parameters; only the first ones are read"));
    }
    Set<String> seen = new HashSet<>();
    for (Parameter parameter : sorted) {
      for (Parsed parsed : parse(parameter)) {
        if (parsed.problem() != null) {
          problems.add(parsed.problem());
        } else if (!seen.add(parsed.query().name())) {
          problems.add(
              invalid(
                  parsed.query().name(), "Another query has the name " + parsed.query().name()));
        } else if (queries.size() == MAX_QUERIES) {
          problems.add(limit("More than " + MAX_QUERIES + " queries; " + parsed.query().name()));
        } else {
          queries.add(parsed.query());
        }
      }
    }
    return new Loaded(List.copyOf(queries), List.copyOf(problems));
  }

  private record Parsed(QueryDefinition query, Problem problem) {}

  private static List<Parsed> parse(Parameter parameter) {
    JsonNode root;
    try {
      root = YAML.readTree(parameter.value());
    } catch (JsonProcessingException e) {
      return List.of(problem(invalid(parameter.name(), "Invalid YAML: " + e.getOriginalMessage())));
    }
    if (root != null && root.isObject()) {
      return List.of(parseQuery(parameter.name(), (ObjectNode) root, 0));
    }
    if (root == null || !root.isArray() || root.isEmpty()) {
      return List.of(
          problem(invalid(parameter.name(), "Expected a query or a non-empty list of queries")));
    }
    List<Parsed> parsed = new ArrayList<>();
    for (int i = 0; i < root.size(); i++) {
      JsonNode node = root.get(i);
      if (node.isObject()) {
        parsed.add(parseQuery(parameter.name(), (ObjectNode) node, i + 1));
      } else {
        parsed.add(problem(invalid(parameter.name() + "/#" + (i + 1), "Expected a query")));
      }
    }
    return parsed;
  }

  /**
   * @param position position in the parameter's list, from 1, or 0 when the parameter holds this
   *     query alone, so it may go without a name
   */
  private static Parsed parseQuery(String parameter, ObjectNode node, int position) {
    JsonNode nameNode = node.get("name");
    String name = nameNode == null || !nameNode.isTextual() ? null : nameNode.asText().trim();
    String id;
    if (name == null || name.isEmpty()) {
      if (position > 0) {
        return problem(invalid(parameter + "/#" + position, "A query in a list needs a name"));
      }
      id = parameter;
    } else {
      id = parameter + "/" + name;
    }
    node.put("name", id);
    try {
      return new Parsed(YAML.treeToValue(node, QueryDefinition.class), null);
    } catch (JsonProcessingException | IllegalArgumentException e) {
      return problem(invalid(id, rootMessage(e)));
    }
  }

  private static String rootMessage(Throwable e) {
    Throwable cause = e;
    while (cause.getCause() != null) {
      cause = cause.getCause();
    }
    return cause instanceof JsonProcessingException json
        ? json.getOriginalMessage()
        : cause.getMessage();
  }

  private static Parsed problem(Problem problem) {
    return new Parsed(null, problem);
  }

  private static Problem invalid(String query, String message) {
    return new Problem(
        query, QueryErrorType.INVALID_DEFINITION, new IllegalArgumentException(message));
  }

  private static Problem limit(String message) {
    return new Problem(ALL, QueryErrorType.LIMIT_EXCEEDED, new IllegalArgumentException(message));
  }

  /** Forgets every target, so a SnapStart snapshot does not restore stale queries. */
  public void clear() {
    entries.clear();
  }
}
