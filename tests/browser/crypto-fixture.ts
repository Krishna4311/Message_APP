import * as envelope from "../../src/lib/crypto/envelope";
import * as keyStore from "../../src/lib/crypto/keyStore";

Object.assign(window, { cryptoFixture: { ...envelope, ...keyStore } });
