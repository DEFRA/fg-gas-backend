import Boom from "@hapi/boom";
import { BSON } from "mongodb";
import { createHash } from "node:crypto";
import { config } from "../common/config.js";

const buildExportUrl = (sourceUrl, code) => {
  const base = sourceUrl.replace(/\/+$/, "");
  const query = new URLSearchParams({ code });
  return `${base}/internal/migrations/agreements?${query.toString()}`;
};

const computeSourceChecksum = (rawText) =>
  `sha256:${createHash("sha256").update(rawText).digest("hex")}`;

export const fetchLegacyMigrationSource = async (code) => {
  const { sourceUrl, token } = config.legacyMigration;
  if (!sourceUrl || !token) {
    throw Boom.badImplementation(
      "Legacy migration source URL and token must be configured",
    );
  }

  const response = await fetch(buildExportUrl(sourceUrl, code), {
    method: "GET",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    throw Boom.badGateway(
      `Legacy migration source returned HTTP ${response.status}`,
    );
  }

  const rawText = await response.text();
  const payload = BSON.EJSON.deserialize(JSON.parse(rawText));

  return {
    code: payload.code,
    claimIdCounter: payload.claimIdCounter,
    agreements: payload.agreements ?? [],
    sourceChecksum: computeSourceChecksum(rawText),
  };
};
