package io.truemark.databasecollector;

import java.sql.SQLException;
import java.sql.SQLTimeoutException;
import java.util.Set;

/**
 * Why a query produced no metrics: the {@code ErrorType} dimension of the {@code QueryError}
 * metric. Kept to a small fixed set so the metric stays low in cardinality; the raw SQLState and
 * vendor code are logged alongside.
 */
public enum QueryErrorType {
  SYNTAX_ERROR("SyntaxError"),
  PERMISSION_DENIED("PermissionDenied"),
  /** A table, view, column or function the SQL refers to does not exist. */
  MISSING_OBJECT("MissingObject"),
  /** The query ran, but its result lacks a column named under dimensions or metrics. */
  MISSING_COLUMN("MissingColumn"),
  /** A value could not be converted, such as text read as a metric. */
  DATA_ERROR("DataError"),
  TIMEOUT("Timeout"),
  CONNECTION_ERROR("ConnectionError"),
  /** The invocation ran out of time before the query could start. */
  OUT_OF_TIME("OutOfTime"),
  /** The YAML in the parameter is not a valid query. */
  INVALID_DEFINITION("InvalidDefinition"),
  /** The parameters could not be read from Parameter Store. */
  PARAMETER_UNAVAILABLE("ParameterUnavailable"),
  /** More parameters or queries than a target may have. */
  LIMIT_EXCEEDED("LimitExceeded"),
  OTHER("Other");

  private static final Set<String> TIMEOUT_STATES = Set.of("57014", "HY008", "70100");
  private static final Set<String> MISSING_OBJECT_STATES =
      Set.of("42P01", "42703", "42883", "42704", "42S02", "42S22", "3F000");

  private final String label;

  QueryErrorType(String label) {
    this.label = label;
  }

  /** Value written to the {@code ErrorType} dimension. */
  public String label() {
    return label;
  }

  /**
   * Classifies a failed query. MySQL, Oracle and SQL Server report most errors with a generic
   * SQLState such as 42000, so their vendor codes are checked first.
   */
  static QueryErrorType of(Engine engine, SQLException e) {
    if (e instanceof QueryRunner.MissingColumnException) {
      return MISSING_COLUMN;
    }
    if (e instanceof SQLTimeoutException) {
      return TIMEOUT;
    }
    QueryErrorType byVendor = byVendorCode(engine, e.getErrorCode());
    if (byVendor != null) {
      return byVendor;
    }
    String state = e.getSQLState() == null ? "" : e.getSQLState();
    if (TIMEOUT_STATES.contains(state)) {
      return TIMEOUT;
    }
    if (MISSING_OBJECT_STATES.contains(state)) {
      return MISSING_OBJECT;
    }
    if (state.equals("42501")) {
      return PERMISSION_DENIED;
    }
    if (state.equals("42601")) {
      return SYNTAX_ERROR;
    }
    if (state.startsWith("08")) {
      return CONNECTION_ERROR;
    }
    if (state.startsWith("22")) {
      return DATA_ERROR;
    }
    return OTHER;
  }

  private static QueryErrorType byVendorCode(Engine engine, int code) {
    return switch (engine) {
      case POSTGRESQL -> null;
      case MYSQL ->
          switch (code) {
            case 1064 -> SYNTAX_ERROR;
            case 1044, 1142, 1143, 1227, 1370 -> PERMISSION_DENIED;
            case 1049, 1054, 1146, 1305 -> MISSING_OBJECT;
            case 1317, 1969, 3024 -> TIMEOUT;
            case 1292, 1366, 1365 -> DATA_ERROR;
            default -> null;
          };
      case ORACLE ->
          switch (code) {
            case 900, 905, 906, 907, 917, 923, 933, 936 -> SYNTAX_ERROR;
            case 1031 -> PERMISSION_DENIED;
            case 904, 942, 4043 -> MISSING_OBJECT;
            case 1013 -> TIMEOUT;
            case 1476, 1722 -> DATA_ERROR;
            default -> null;
          };
      case SQLSERVER ->
          switch (code) {
            case 102, 156, 170 -> SYNTAX_ERROR;
            case 229, 230, 297, 300 -> PERMISSION_DENIED;
            case 207, 208, 2812, 4121 -> MISSING_OBJECT;
            case 245, 8114, 8134 -> DATA_ERROR;
            default -> null;
          };
    };
  }
}
