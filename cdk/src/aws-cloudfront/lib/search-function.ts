/**
 * Source of a `search(querystring)` helper for CloudFront functions, which turns
 * the event's querystring object back into text. It keeps to ES 5.1 because
 * runtime 1.0 needs that and runtime 2.0 has no `for...of`.
 */
export const SEARCH_FUNCTION = `
function search(querystring) {
  var params = [];
  for (var name in querystring) {
    var values = querystring[name].multiValue || [querystring[name]];
    for (var i = 0; i < values.length; i++) {
      params.push(name + "=" + values[i].value);
    }
  }
  return params.length ? "?" + params.join("&") : "";
}`;
