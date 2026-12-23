const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.MARQUEE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "marquee-test-visitor-auth-"));
delete process.env.DATABASE_URL;
const { plexAccessFromResources, firstSignedIn } = require("../server/routes/visitorAuth");

const ID = "0123456789abcdef0123456789abcdef01234567";

test("owned server listed as provides=sync still grants access", () => {
  const res = [{ name: "Home Server", clientIdentifier: ID, provides: "sync", owned: true }];
  assert.deepStrictEqual(plexAccessFromResources(res, ID), { hasAccess: true, owned: true });
});

test("shared server grants non-owner access", () => {
  const res = [{ clientIdentifier: ID, provides: "server", owned: false }];
  assert.deepStrictEqual(plexAccessFromResources(res, ID), { hasAccess: true, owned: false });
});

test("other servers and players do not grant access", () => {
  const res = [{ clientIdentifier: "other", provides: "server", owned: true }, null];
  assert.deepStrictEqual(plexAccessFromResources(res, ID), { hasAccess: false, owned: false });
  assert.deepStrictEqual(plexAccessFromResources(null, ID), { hasAccess: false, owned: false });
});

test("either sign-in code will do, and one that ran out doesn't spoil the other", async () => {
  const waiting = () => Promise.resolve({ id: 1, authToken: null });
  const signedIn = () => Promise.resolve({ id: 2, authToken: "t" });
  const gone = () => Promise.reject(new Error("404"));
  assert.equal((await firstSignedIn([waiting(), signedIn()])).authToken, "t");
  assert.equal((await firstSignedIn([gone(), signedIn()])).authToken, "t");
  assert.equal((await firstSignedIn([waiting(), gone()])).authToken, null);
  await assert.rejects(firstSignedIn([gone(), gone()]));
});
