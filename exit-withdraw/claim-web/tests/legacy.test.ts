import { describe, it, expect } from "vitest";
import { utils } from "@ckb-lumos/base";
import { encodeToAddress } from "@ckb-lumos/helpers";
import { predefined } from "@ckb-lumos/config-manager";
import { Wallet as EthersWallet, getBytes, hexlify } from "ethers";
import legacyDeps from "../mainnet-legacy-dependencies.json";
import standardDeps from "../mainnet-dependencies.json";
import type { BuildRequest, Config, Quote, Script } from "../src/types";
import {
  LEGACY_OMNI,
  OMNI,
  SUDT,
  digest,
  transferTokens,
  verifyLegacyMigrationQuote,
  verifyWalletSignature,
} from "../src/verify";

const ETH = "0x0789803c0c3aea48414dde30d25437e537dc1b2a";
const OTHER_ETH = "0x1111111111111111111111111111111111111111";

const toAddr = (codeHash: string, eth: string) =>
  encodeToAddress(
    { codeHash, hashType: "type", args: `0x01${eth.slice(2)}00` },
    { config: predefined.LINA },
  );

const u128LeHex = (n: bigint) => {
  const b = new Uint8Array(16);
  let v = n;
  for (let i = 0; i < 16; i++) {
    b[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return hexlify(b);
};

const scriptHash = (s: Script) =>
  utils.computeScriptHash({
    codeHash: s.code_hash,
    hashType: s.hash_type,
    args: s.args,
  });

const PLACEHOLDER_WITNESS =
  "0x69000000100000006900000069000000550000005500000010000000550000005500000041000000" +
  "00".repeat(65);

function makeValidLegacyFixture() {
  const destAddr = toAddr(OMNI, ETH);
  const feeRate = 1000;
  const legacyLock: Script = {
    code_hash: LEGACY_OMNI,
    hash_type: "type",
    args: `0x01${ETH.slice(2)}00`,
  };
  const destLock: Script = {
    code_hash: OMNI,
    hash_type: "type",
    args: `0x01${ETH.slice(2)}00`,
  };
  const input1Cap = 6_499_996_260n;
  const input2Cap = 4_564_512_041_112n;
  const totalIn = input1Cap + input2Cap;

  const request: BuildRequest = {
    address: ETH,
    destination: destAddr,
    inputs: [
      {
        tx_hash:
          "0x624fe954898a82ae4e8227f18f877e1c709784ab69197ddd5202298b67ce8156",
        index: "0x0",
      },
      {
        tx_hash:
          "0x959ed006f83397ebe8bcae8814ab9c378c94795b77f0c9a5238b04f5d6ba75f8",
        index: "0x0",
      },
    ],
  };

  const baseTx: Quote["transaction"] = {
    version: "0x0",
    cell_deps: legacyDeps.map((d) => ({
      out_point: d.out_point,
      dep_type: d.dep_type as "code",
    })),
    header_deps: [],
    inputs: request.inputs.map((p) => ({ since: "0x0", previous_output: p })),
    outputs: [{ capacity: "0x0", lock: destLock, type: null }],
    outputs_data: ["0x"],
    witnesses: [PLACEHOLDER_WITNESS, "0x"],
  };
  const sizing = digest(baseTx);
  const fee = (BigInt(sizing.size) * BigInt(feeRate) + 999n) / 1000n;
  const outCap = totalIn - fee;
  baseTx.outputs[0].capacity = `0x${outCap.toString(16)}`;
  const finalDigest = digest(baseTx);

  const quote: Quote = {
    address: ETH,
    destination: destAddr,
    destination_lock: destLock,
    input_cells: [
      {
        out_point: request.inputs[0],
        output: {
          capacity: `0x${input1Cap.toString(16)}`,
          lock: legacyLock,
          type: null,
        },
        output_data: "0x",
        block_number: "0x63d2d8",
        tx_index: "0x1",
      },
      {
        out_point: request.inputs[1],
        output: {
          capacity: `0x${input2Cap.toString(16)}`,
          lock: legacyLock,
          type: null,
        },
        output_data: "0x",
        block_number: "0xba9e9a",
        tx_index: "0x1",
      },
    ],
    transaction: baseTx,
    transaction_hash: finalDigest.hash,
    signing_message: finalDigest.message,
    fee_shannons: fee.toString(),
    fee_rate: feeRate,
    received_capacity_shannons: outCap.toString(),
    minimum_capacity_shannons: "6300000000",
  };

  const config: Pick<
    Config,
    "assets" | "legacy_dependencies" | "fee_rate" | "max_fee_shannons"
  > = {
    assets: [
      {
        asset_id: 1,
        symbol: "CKB",
        decimals: 8,
        l1_decimals: 8,
        type_hash: "0x" + "00".repeat(32),
      },
    ],
    legacy_dependencies: legacyDeps as Config["legacy_dependencies"],
    fee_rate: feeRate,
    max_fee_shannons: "1000000",
  };

  return { request, quote, config };
}

function makeSudtLegacyFixture() {
  const destAddr = toAddr(OMNI, ETH);
  const feeRate = 1000;
  const legacyLock: Script = {
    code_hash: LEGACY_OMNI,
    hash_type: "type",
    args: `0x01${ETH.slice(2)}00`,
  };
  const destLock: Script = {
    code_hash: OMNI,
    hash_type: "type",
    args: `0x01${ETH.slice(2)}00`,
  };
  const knownType: Script = {
    code_hash: SUDT,
    hash_type: "type",
    args: "0x" + "11".repeat(32),
  };
  const unknownType: Script = {
    code_hash: SUDT,
    hash_type: "type",
    args: "0x" + "22".repeat(32),
  };
  const knownHash = scriptHash(knownType);
  const unknownHash = scriptHash(unknownType);

  const ckbIn = 20_000_000_000n; // 200 CKB
  const knownIn1 = 14_400_000_000n; // 144 CKB
  const unknownIn = 14_400_000_000n; // 144 CKB
  const totalIn = ckbIn + knownIn1 + unknownIn;

  const knownAmt = 250_000_000n;
  const unknownAmt = 999_999n;

  const request: BuildRequest = {
    address: ETH,
    destination: destAddr,
    inputs: [
      {
        tx_hash:
          "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        index: "0x0",
      },
      {
        tx_hash:
          "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        index: "0x1",
      },
      {
        tx_hash:
          "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        index: "0x2",
      },
    ],
  };

  const knownOutCap = 14_400_000_000n;
  const unknownOutCap = 14_400_000_000n;
  const baseTx: Quote["transaction"] = {
    version: "0x0",
    cell_deps: legacyDeps.map((d) => ({
      out_point: d.out_point,
      dep_type: d.dep_type as "code",
    })),
    header_deps: [],
    inputs: request.inputs.map((p) => ({ since: "0x0", previous_output: p })),
    outputs: [
      { capacity: "0x0", lock: destLock, type: null },
      {
        capacity: `0x${knownOutCap.toString(16)}`,
        lock: destLock,
        type: knownType,
      },
      {
        capacity: `0x${unknownOutCap.toString(16)}`,
        lock: destLock,
        type: unknownType,
      },
    ],
    outputs_data: ["0x", u128LeHex(knownAmt), u128LeHex(unknownAmt)],
    witnesses: [PLACEHOLDER_WITNESS, "0x", "0x"],
  };
  const sizing = digest(baseTx);
  const fee = (BigInt(sizing.size) * BigInt(feeRate) + 999n) / 1000n;
  const ckbOutCap = totalIn - knownOutCap - unknownOutCap - fee;
  baseTx.outputs[0].capacity = `0x${ckbOutCap.toString(16)}`;
  const finalDigest = digest(baseTx);

  // Min capacity: plain OmniLock cell = (8 + 33 + 22) = 63 CKB;
  // sUDT OmniLock cell = (8 + 33 + 22 + 33 + 32 + 16) = 144 CKB each.
  const minCap = 6_300_000_000n + 14_400_000_000n + 14_400_000_000n;

  const quote: Quote = {
    address: ETH,
    destination: destAddr,
    destination_lock: destLock,
    input_cells: [
      {
        out_point: request.inputs[0],
        output: {
          capacity: `0x${ckbIn.toString(16)}`,
          lock: legacyLock,
          type: null,
        },
        output_data: "0x",
        block_number: "0x63d2d8",
        tx_index: "0x0",
      },
      {
        out_point: request.inputs[1],
        output: {
          capacity: `0x${knownIn1.toString(16)}`,
          lock: legacyLock,
          type: knownType,
        },
        output_data: u128LeHex(knownAmt),
        block_number: "0x63d2d9",
        tx_index: "0x1",
      },
      {
        out_point: request.inputs[2],
        output: {
          capacity: `0x${unknownIn.toString(16)}`,
          lock: legacyLock,
          type: unknownType,
        },
        output_data: u128LeHex(unknownAmt),
        block_number: "0x63d2da",
        tx_index: "0x2",
      },
    ],
    transaction: baseTx,
    transaction_hash: finalDigest.hash,
    signing_message: finalDigest.message,
    fee_shannons: fee.toString(),
    fee_rate: feeRate,
    received_capacity_shannons: (totalIn - fee).toString(),
    minimum_capacity_shannons: minCap.toString(),
  };

  const config: Pick<
    Config,
    "assets" | "legacy_dependencies" | "fee_rate" | "max_fee_shannons"
  > = {
    assets: [
      {
        asset_id: 1,
        symbol: "CKB",
        decimals: 8,
        l1_decimals: 8,
        type_hash: "0x" + "00".repeat(32),
      },
      {
        asset_id: 2,
        symbol: "USDC",
        decimals: 6,
        l1_decimals: 6,
        type_hash: knownHash,
      },
      {
        asset_id: 3,
        symbol: null,
        decimals: null,
        l1_decimals: null,
        type_hash: unknownHash,
      },
    ],
    legacy_dependencies: legacyDeps as Config["legacy_dependencies"],
    fee_rate: feeRate,
    max_fee_shannons: "1000000",
  };

  return { request, quote, config, knownAmt, unknownAmt };
}

function resignDigest(q: Quote) {
  const d = digest(q.transaction);
  q.transaction_hash = d.hash;
  q.signing_message = d.message;
  return d;
}

describe("Legacy OmniLock v1 -> Standard OmniLock v2 migration verification", () => {
  it("accepts a valid Legacy v1 -> own Standard v2 quote", () => {
    const { request, quote, config } = makeValidLegacyFixture();
    expect(verifyLegacyMigrationQuote(quote, request, config)).toBe(quote);
  });

  it("accepts sUDT migration with conservation including unknown sUDT (l1_decimals: null)", () => {
    const { request, quote, config, knownAmt, unknownAmt } =
      makeSudtLegacyFixture();
    expect(verifyLegacyMigrationQuote(quote, request, config)).toBe(quote);

    const tokens = transferTokens(quote, config);
    expect(tokens).toHaveLength(2);
    expect(tokens[0].asset.symbol).toBe("USDC");
    expect(tokens[0].raw).toBe(knownAmt.toString());
    expect(tokens[1].asset.symbol).toBeNull();
    expect(tokens[1].asset.l1_decimals).toBeNull();
    expect(tokens[1].raw).toBe(unknownAmt.toString());
  });

  it("rejects sUDT burn and sUDT inflation", () => {
    const { request, quote, config, knownAmt } = makeSudtLegacyFixture();

    const burned = structuredClone(quote);
    burned.transaction.outputs_data[1] = u128LeHex(knownAmt - 1n);
    resignDigest(burned);
    expect(() =>
      verifyLegacyMigrationQuote(burned, request, config),
    ).toThrow(/Token amounts changed/);

    const inflated = structuredClone(quote);
    inflated.transaction.outputs_data[1] = u128LeHex(knownAmt + 1n);
    resignDigest(inflated);
    expect(() =>
      verifyLegacyMigrationQuote(inflated, request, config),
    ).toThrow(/Token amounts changed/);
  });

  it("rejects multi-output lock substitution", () => {
    const { request, quote, config } = makeSudtLegacyFixture();
    const attackerLock: Script = {
      code_hash: OMNI,
      hash_type: "type",
      args: `0x01${OTHER_ETH.slice(2)}00`,
    };
    const sub = structuredClone(quote);
    sub.transaction.outputs[1].lock = attackerLock;
    resignDigest(sub);
    expect(() => verifyLegacyMigrationQuote(sub, request, config)).toThrow(
      /output destination or change owner was substituted/i,
    );

    // Also reject redirecting a second output back to the user's legacy lock
    const toLegacy = structuredClone(quote);
    toLegacy.transaction.outputs[2].lock = {
      code_hash: LEGACY_OMNI,
      hash_type: "type",
      args: `0x01${ETH.slice(2)}00`,
    };
    resignDigest(toLegacy);
    expect(() => verifyLegacyMigrationQuote(toLegacy, request, config)).toThrow(
      /output destination or change owner was substituted/i,
    );
  });

  it("rejects any destination other than the user's own Standard OmniLock v2", () => {
    const { request, quote, config } = makeValidLegacyFixture();
    const otherDest = toAddr(OMNI, OTHER_ETH);
    expect(() =>
      verifyLegacyMigrationQuote(
        quote,
        { ...request, destination: otherDest },
        config,
      ),
    ).toThrow(/own standard OmniLock v2/);

    // Also reject sending back to Legacy OmniLock v1
    const legacyDest = toAddr(LEGACY_OMNI, ETH);
    expect(() =>
      verifyLegacyMigrationQuote(
        quote,
        { ...request, destination: legacyDest },
        config,
      ),
    ).toThrow(/own standard OmniLock v2/);
  });

  it("rejects partial amounts", () => {
    const { request, quote, config } = makeValidLegacyFixture();
    expect(() =>
      verifyLegacyMigrationQuote(
        quote,
        { ...request, amounts: [{ asset_id: 1, raw: "10000000000" }] },
        config,
      ),
    ).toThrow(/partial amounts/);
  });

  it("rejects v2 dependencies instead of legacy dependencies", () => {
    const { request, quote, config } = makeValidLegacyFixture();
    const q = structuredClone(quote);
    q.transaction.cell_deps = standardDeps.map((d) => ({
      out_point: d.out_point,
      dep_type: d.dep_type as "code",
    }));
    expect(() => verifyLegacyMigrationQuote(q, request, config)).toThrow(
      /Dependencies changed/,
    );
  });

  it("rejects pinned legacy dependency mismatch in config", () => {
    const { request, quote, config } = makeValidLegacyFixture();
    const tamperedDeps = structuredClone(config.legacy_dependencies!);
    tamperedDeps[0].data_hash = "0x" + "ff".repeat(32);
    expect(() =>
      verifyLegacyMigrationQuote(quote, request, {
        ...config,
        legacy_dependencies: tamperedDeps,
      }),
    ).toThrow(/pinned mainnet dependencies/);
  });

  it("rejects input locked by Standard OmniLock v2 instead of Legacy v1", () => {
    const { request, quote, config } = makeValidLegacyFixture();
    const q = structuredClone(quote);
    q.input_cells[0].output.lock.code_hash = OMNI;
    expect(() => verifyLegacyMigrationQuote(q, request, config)).toThrow(
      /Cell belongs to another ETH address/,
    );
  });

  it("rejects non-canonical duplicate input keys (0x0 vs 0x00 and mixed-case tx_hash)", () => {
    const { request, quote, config } = makeValidLegacyFixture();

    const dupIndexReq = structuredClone(request);
    dupIndexReq.inputs[1] = {
      tx_hash: dupIndexReq.inputs[0].tx_hash,
      index: "0x00",
    };
    const dupIndexQuote = structuredClone(quote);
    dupIndexQuote.input_cells[1].out_point = dupIndexReq.inputs[1];
    dupIndexQuote.transaction.inputs[1].previous_output = dupIndexReq.inputs[1];
    expect(() =>
      verifyLegacyMigrationQuote(dupIndexQuote, dupIndexReq, config),
    ).toThrow(/Duplicate input/);

    const dupCaseReq = structuredClone(request);
    dupCaseReq.inputs[1] = {
      tx_hash: dupCaseReq.inputs[0].tx_hash.toUpperCase().replace("0X", "0x"),
      index: dupCaseReq.inputs[0].index,
    };
    const dupCaseQuote = structuredClone(quote);
    dupCaseQuote.input_cells[1].out_point = dupCaseReq.inputs[1];
    dupCaseQuote.transaction.inputs[1].previous_output = dupCaseReq.inputs[1];
    expect(() =>
      verifyLegacyMigrationQuote(dupCaseQuote, dupCaseReq, config),
    ).toThrow(/Duplicate input/);
  });

  it("rejects witness, digest, since, header_deps, and version tampering", () => {
    const { request, quote, config } = makeValidLegacyFixture();

    const badWitness0 = structuredClone(quote);
    badWitness0.transaction.witnesses[0] = "0x";
    expect(() =>
      verifyLegacyMigrationQuote(badWitness0, request, config),
    ).toThrow(/Unexpected signing witness/);

    const badWitness1 = structuredClone(quote);
    badWitness1.transaction.witnesses[1] = "0x01";
    expect(() =>
      verifyLegacyMigrationQuote(badWitness1, request, config),
    ).toThrow(/Unexpected signing witness/);

    const badHash = structuredClone(quote);
    badHash.transaction_hash = "0x" + "aa".repeat(32);
    expect(() => verifyLegacyMigrationQuote(badHash, request, config)).toThrow(
      /Signing digest does not match/,
    );

    const badMessage = structuredClone(quote);
    badMessage.signing_message = "0x" + "bb".repeat(32);
    expect(() =>
      verifyLegacyMigrationQuote(badMessage, request, config),
    ).toThrow(/Signing digest does not match/);

    const badSince = structuredClone(quote);
    badSince.transaction.inputs[0].since = "0x1";
    resignDigest(badSince);
    expect(() => verifyLegacyMigrationQuote(badSince, request, config)).toThrow(
      /Input changed/,
    );

    const badHeaderDeps = structuredClone(quote);
    badHeaderDeps.transaction.header_deps = ["0x" + "cc".repeat(32)];
    expect(() =>
      verifyLegacyMigrationQuote(badHeaderDeps, request, config),
    ).toThrow(/Unexpected transaction fields/);

    const badVersion = structuredClone(quote);
    badVersion.transaction.version = "0x1";
    expect(() =>
      verifyLegacyMigrationQuote(badVersion, request, config),
    ).toThrow(/Unexpected transaction fields/);
  });

  it("rejects fee mismatch, fee_rate bounds, and max_fee_shannons bounds", () => {
    const { request, quote, config } = makeValidLegacyFixture();
    const q = structuredClone(quote);
    q.fee_shannons = "999";
    expect(() => verifyLegacyMigrationQuote(q, request, config)).toThrow(
      /Network fee differs/,
    );

    const qHigh = structuredClone(quote);
    qHigh.transaction.outputs[0].capacity =
      "0x" + (4_560_000_000_000n).toString(16);
    resignDigest(qHigh);
    qHigh.fee_shannons = "11012037372";
    expect(() => verifyLegacyMigrationQuote(qHigh, request, config)).toThrow(
      /Network fee differs/,
    );

    // Exceeds configured max_fee_shannons
    expect(() =>
      verifyLegacyMigrationQuote(quote, request, {
        ...config,
        max_fee_shannons: "100",
      }),
    ).toThrow(/Network fee exceeds/);

    // fee_rate below minimum (0) or above maximum (100001)
    expect(() =>
      verifyLegacyMigrationQuote(
        { ...quote, fee_rate: 0 },
        request,
        { ...config, fee_rate: 0 },
      ),
    ).toThrow(/Fee\/size limit exceeded/);

    expect(() =>
      verifyLegacyMigrationQuote(
        { ...quote, fee_rate: 100001 },
        request,
        { ...config, fee_rate: 100001 },
      ),
    ).toThrow(/Fee\/size limit exceeded|Network fee exceeds/);

    // Quote fee_rate differs from config fee_rate
    expect(() =>
      verifyLegacyMigrationQuote(
        { ...quote, fee_rate: config.fee_rate + 1 },
        request,
        config,
      ),
    ).toThrow(/Fee\/size limit exceeded/);
  });

  it("verifies wallet personal_sign signatures and rejects wrong signers", async () => {
    const signer = EthersWallet.createRandom();
    const other = EthersWallet.createRandom();
    const msg = "0x" + "12".repeat(32);
    const sig = await signer.signMessage(getBytes(msg));

    expect(() =>
      verifyWalletSignature(msg, sig, signer.address.toLowerCase()),
    ).not.toThrow();
    expect(() =>
      verifyWalletSignature(msg, sig, other.address.toLowerCase()),
    ).toThrow(/signed with a different account/);
  });
});
