package io.truemark.databasecollector;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/** Runs a {@link QueryDefinition} and turns its result rows into metric values. */
public class QueryRunner {
  /**
   * The metrics read from one result row.
   *
   * @param dimensions dimension column values, in the order the query defines them
   * @param values metric values keyed by metric name; a NULL column is left out
   */
  public record Row(Map<String, String> dimensions, Map<String, Double> values) {}

  /**
   * @param truncated whether the row limit was reached, so rows may have been left out
   */
  public record Result(List<Row> rows, boolean truncated) {}

  /** The result lacks a column the query definition names. */
  public static class MissingColumnException extends SQLException {
    MissingColumnException(String message) {
      super(message);
    }
  }

  private final int maxRows;

  /**
   * @param maxRows rows read from one query; this bounds how many metric series a query can create
   */
  public QueryRunner(int maxRows) {
    this.maxRows = maxRows;
  }

  /**
   * @param timeoutSeconds how long the query may run
   */
  public Result run(Connection connection, QueryDefinition query, int timeoutSeconds)
      throws SQLException {
    List<Row> rows = new ArrayList<>();
    try (Statement statement = connection.createStatement()) {
      statement.setQueryTimeout(timeoutSeconds);
      // One extra row tells a result that was cut off from one that fills the limit exactly.
      statement.setMaxRows(maxRows + 1);
      try (ResultSet result = statement.executeQuery(query.sql())) {
        requireColumns(result.getMetaData(), query);
        while (result.next()) {
          if (rows.size() == maxRows) {
            return new Result(rows, true);
          }
          Map<String, String> dimensions = new LinkedHashMap<>();
          for (String dimension : query.dimensions()) {
            String value = result.getString(dimension);
            // CloudWatch rejects a dimension value that is empty or only whitespace.
            dimensions.put(dimension, value == null || value.isBlank() ? "null" : value);
          }
          Map<String, Double> values = new LinkedHashMap<>();
          for (QueryDefinition.Metric metric : query.metrics()) {
            double value = result.getDouble(metric.column());
            if (!result.wasNull() && Double.isFinite(value)) {
              values.put(metric.name(), value);
            }
          }
          rows.add(new Row(dimensions, values));
        }
      }
    }
    return new Result(rows, false);
  }

  /**
   * Checks the columns up front, so a misnamed one is reported as such rather than as whatever each
   * driver throws for it. Labels are compared ignoring case, as JDBC drivers look them up.
   */
  private static void requireColumns(ResultSetMetaData metadata, QueryDefinition query)
      throws SQLException {
    Set<String> labels = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
    for (int i = 1; i <= metadata.getColumnCount(); i++) {
      labels.add(metadata.getColumnLabel(i));
    }
    Set<String> missing = new TreeSet<>();
    query.dimensions().stream().filter(c -> !labels.contains(c)).forEach(missing::add);
    query.metrics().stream()
        .map(QueryDefinition.Metric::column)
        .filter(c -> !labels.contains(c))
        .forEach(missing::add);
    if (!missing.isEmpty()) {
      throw new MissingColumnException(
          "Result has no column "
              + String.join(", ", missing)
              + "; it has "
              + String.join(", ", labels));
    }
  }
}
