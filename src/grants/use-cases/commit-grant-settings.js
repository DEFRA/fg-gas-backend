import { GrantSettings, settingsChanged } from "../models/grant-settings.js";
import {
  findByGrantCode,
  saveAtRevision,
} from "../repositories/grant-settings.repository.js";

export const findSettingsOrClosed = async (grantCode, session) =>
  (await findByGrantCode(grantCode, session)) ??
  GrantSettings.closed(grantCode);

/**
 * The authoritative revision check: a conditional update inside the caller's
 * transaction. Throwing rolls the whole transaction back.
 */
export const commitGrantSettings = async (settings, revision, session) => {
  if (!(await saveAtRevision(settings, revision, session))) {
    throw settingsChanged(
      await findSettingsOrClosed(settings.grantCode, session),
    );
  }
  settings.advanceRevision();
};
