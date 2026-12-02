import Boom from "@hapi/boom";
import { config } from "../../common/config.js";
import { wreck } from "../../common/wreck.js";

// Temporary FGP-1320 client for the Agreements API's legacy export.
export const fetchLegacyAgreements = async (code) => {
  const { sourceUrl, token } = config.legacyAgreementImport;
  const url = new URL("/internal/migrations/agreements", sourceUrl);
  url.searchParams.set("code", code);

  try {
    const { payload } = await wreck.get(url.toString(), {
      headers: { authorization: `Bearer ${token}` },
      json: "force",
    });
    return payload.agreements;
  } catch (error) {
    const detail = error.data?.payload?.errorMessage ?? error.message;
    throw Boom.badGateway(`Legacy agreements source failed: ${detail}`);
  }
};
