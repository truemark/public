package io.truemark.databasecollector;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.sql.SQLException;
import java.sql.SQLTimeoutException;
import org.junit.jupiter.api.Test;

class QueryErrorTypeTest {
  private static QueryErrorType of(Engine engine, String state, int code) {
    return QueryErrorType.of(engine, new SQLException("x", state, code));
  }

  @Test
  void classifiesPostgresBySqlState() {
    assertEquals(QueryErrorType.SYNTAX_ERROR, of(Engine.POSTGRESQL, "42601", 0));
    assertEquals(QueryErrorType.PERMISSION_DENIED, of(Engine.POSTGRESQL, "42501", 0));
    assertEquals(QueryErrorType.MISSING_OBJECT, of(Engine.POSTGRESQL, "42P01", 0));
    assertEquals(QueryErrorType.TIMEOUT, of(Engine.POSTGRESQL, "57014", 0));
    assertEquals(QueryErrorType.DATA_ERROR, of(Engine.POSTGRESQL, "22012", 0));
    assertEquals(QueryErrorType.CONNECTION_ERROR, of(Engine.POSTGRESQL, "08006", 0));
    assertEquals(QueryErrorType.OTHER, of(Engine.POSTGRESQL, "XX000", 0));
    assertEquals(QueryErrorType.OTHER, of(Engine.POSTGRESQL, null, 0));
  }

  @Test
  void classifiesGeneric42000ByVendorCode() {
    assertEquals(QueryErrorType.SYNTAX_ERROR, of(Engine.MYSQL, "42000", 1064));
    assertEquals(QueryErrorType.PERMISSION_DENIED, of(Engine.MYSQL, "42000", 1142));
    assertEquals(QueryErrorType.SYNTAX_ERROR, of(Engine.ORACLE, "42000", 933));
    assertEquals(QueryErrorType.MISSING_OBJECT, of(Engine.ORACLE, "42000", 942));
    assertEquals(QueryErrorType.PERMISSION_DENIED, of(Engine.ORACLE, "72000", 1031));
    assertEquals(QueryErrorType.MISSING_OBJECT, of(Engine.SQLSERVER, "S0002", 208));
    assertEquals(QueryErrorType.PERMISSION_DENIED, of(Engine.SQLSERVER, "S0005", 229));
  }

  @Test
  void classifiesTimeoutsAndMissingColumns() {
    assertEquals(
        QueryErrorType.TIMEOUT,
        QueryErrorType.of(Engine.MYSQL, new SQLTimeoutException("timed out")));
    assertEquals(QueryErrorType.TIMEOUT, of(Engine.SQLSERVER, "HY008", 0));
    assertEquals(
        QueryErrorType.MISSING_COLUMN,
        QueryErrorType.of(Engine.ORACLE, new QueryRunner.MissingColumnException("no column")));
  }
}
