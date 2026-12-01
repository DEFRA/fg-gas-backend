import Boom from "@hapi/boom";
import { BSON } from "mongodb";
import { createHash } from "node:crypto";
import { config } from "../common/config.js";

const SOURCE_TIMEOUT_MS = 30_000;

const buildExportUrl = (sourceUrl, code) => {
  const base = sourceUrl.replace(/\/+$/, "");
  const query = new URLSearchParams({ code });
  return `${base}/internal/migrations/agreements?${query.toString()}`;
};

const computeSourceChecksum = (rawText) =>
  `sha256:${createHash("sha256").update(rawText).digest("hex")}`;

const isValidCounterSeq = (seq) =>
  typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0;

const validateExportPayload = (payload, expectedCode) => {
  if (!payload || typeof payload !== "object") {
    throw Boom.badGateway("Legacy migration source returned malformed payload");
  }
  if (payload.code !== expectedCode) {
    throw Boom.badGateway(
      `Legacy migration source code "${payload.code}" did not match requested "${expectedCode}"`,
    );
  }
  if (!Array.isArray(payload.agreements)) {
    throw Boom.badGateway(
      "Legacy migration source response is missing agreements array",
    );
  }
  if (!isValidCounterSeq(payload.claimIdCounter?.seq)) {
    throw Boom.badGateway(
      "Legacy migration source response has invalid claimIdCounter",
    );
  }
};

const fetchRawExport = async (url, token) => {
  try {
    return await fetch(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
  } catch (error) {
    throw Boom.badGateway(
      `Failed to reach legacy migration source: ${error.message}`,
    );
  }
};

const parseCanonicalEjson = (rawText) => {
  try {
    return BSON.EJSON.deserialize(JSON.parse(rawText));
  } catch (error) {
    throw Boom.badGateway(
      `Failed to parse legacy migration source response: ${error.message}`,
    );
  }
};

const readResponseBody = async (response) => {
  try {
    return await response.text();
  } catch (error) {
    throw Boom.badGateway(
      `Failed to read legacy migration source response: ${error.message}`,
    );
  }
};

export const fetchLegacyMigrationSource = async (code) => {
  const { sourceUrl, token } = config.legacyMigration;
  if (!sourceUrl || !token) {
    throw Boom.badImplementation(
      "Legacy migration source URL and token must be configured",
    );
  }

  const response = await fetchRawExport(buildExportUrl(sourceUrl, code), token);
  if (!response.ok) {
    throw Boom.badGateway(
      `Legacy migration source returned HTTP ${response.status}`,
    );
  }

  const rawText = await readResponseBody(response);
  const payload = parseCanonicalEjson(rawText);
  validateExportPayload(payload, code);

  return {
    code: payload.code,
    claimIdCounter: payload.claimIdCounter,
    agreements: payload.agreements,
    sourceChecksum: computeSourceChecksum(rawText),
  };
};
