// What build.py writes as config.js into a build copy (never in Git): this TV's gateway, this
// TV's key, and the rows of the launch table that are switched on for this TV's family.
// The values here are placeholders that open nothing.
var RUPERT_HELPER_CONFIG = {
  gateway: "http://GATEWAY-ADDRESS:PORT",
  key: "KEY-NOT-IN-GIT",
  table: {
    tag: "0000000000000000",
    rows: {
      "example": {
        target: "ExampleId.ExampleApp",
        operation: "http://samsung.com/appcontrol/operation/eden_resume",
        data: [{ key: "PAYLOAD", value: "{\"values\":\"%ID%\"}" }],
        pattern: "[0-9]{4,12}"
      }
    }
  }
};
