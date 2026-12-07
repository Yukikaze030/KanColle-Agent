import { describe, expect, it } from "vitest";
import { parse } from "../src/main.js";

describe("command line", () => {
  it("takes SQL starting with a -- comment as the query, not an option", () => {
    const options = parse(["query", "-- drops\nSELECT 1", "--limit", "5"]);
    expect(options).toMatchObject({ args: ["query", "-- drops\nSELECT 1"], limit: 5 });
  });

  it("treats everything after a bare -- as positional", () => {
    expect(parse(["query", "--", "--json"])).toMatchObject({ args: ["query", "--json"], json: false });
  });

  it("accepts --name=value", () => {
    expect(parse(["query", "x", "--limit=5", "--data-dir=/d"])).toMatchObject({ limit: 5, dataDir: "/d" });
    expect(typeof parse(["status", "--verbose=1"])).toBe("string");
  });

  it("still rejects unknown options", () => {
    expect(typeof parse(["status", "--verbose"])).toBe("string");
  });

  it("caps --limit and rejects bad values", () => {
    expect(parse(["query", "x", "--limit", "9999"])).toMatchObject({ limit: 500 });
    expect(typeof parse(["query", "x", "--limit", "0"])).toBe("string");
  });
});
