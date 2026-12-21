import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { avatarPath, avatarUrlOf, avatarVersion } from "./model";

const ID = "0b6f0255-1111-4222-8333-444455556666";
const VERSION = "9b09c613-aaaa-4bbb-8ccc-ddddeeeeffff";

describe("profile pictures", () => {
  it("builds the address from the server-held version", () => {
    assert.equal(avatarUrlOf({ id: ID, app_metadata: { avatar: VERSION } }), `/api/avatars/${ID}/${VERSION}`);
  });
  it("has no address without a valid version, and never reads user_metadata", () => {
    for (const app_metadata of [undefined, null, "bad", {}, { avatar: null }, { avatar: 7 }, { avatar: "https://example.com/x.jpg" }]) {
      assert.equal(avatarUrlOf({ id: ID, app_metadata }), null);
    }
    const selfEdited = { id: ID, app_metadata: {}, user_metadata: { avatar: VERSION } };
    assert.equal(avatarUrlOf(selfEdited), null);
    assert.equal(avatarVersion({ avatar: `${VERSION}/../x` }), null);
  });
  it("refuses a path that is not two plain ids", () => {
    assert.equal(avatarPath(ID, VERSION), `${ID}/${VERSION}.jpg`);
    assert.equal(avatarPath("..", VERSION), null);
    assert.equal(avatarPath(ID, "../../secret"), null);
    assert.equal(avatarPath(ID, `${VERSION}\n`), null);
  });
});
