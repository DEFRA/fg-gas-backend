import Boom from "@hapi/boom";

const hasGrantCode = (document) =>
  typeof document.grantCode === "string" &&
  document.grantCode.trim().length > 0;

const isRevision = (value) => Number.isSafeInteger(value) && value >= 0;

export const settingsChanged = (current) => {
  const error = Boom.conflict("Grant settings have changed");
  error.output.payload.errorCode = "GRANT_SETTINGS_CHANGED";
  error.output.payload.details = { current: current.toDocument() };
  return error;
};

export class GrantSettings {
  constructor({ grantCode, open, revision = 0 }) {
    this.grantCode = grantCode;
    this.setOpen(open);
    this.revision = revision;
  }

  static fromDocument(document) {
    if (
      !document ||
      !hasGrantCode(document) ||
      typeof document.open !== "boolean" ||
      (document.revision !== undefined && !isRevision(document.revision))
    ) {
      const error = Boom.internal("Stored grant settings are malformed");
      error.output.payload.errorCode = "MALFORMED_GRANT_SETTINGS";
      throw error;
    }
    return new GrantSettings(document);
  }

  static closed(grantCode) {
    return new GrantSettings({ grantCode, open: false });
  }

  toDocument() {
    return {
      grantCode: this.grantCode,
      open: this.open,
      revision: this.revision,
    };
  }

  checkRevision(revision) {
    if (revision !== this.revision) {
      throw settingsChanged(this);
    }
  }

  advanceRevision() {
    this.revision += 1;
  }

  isOpen() {
    return this.open;
  }

  setOpen(open) {
    if (typeof open !== "boolean") {
      const error = Boom.badRequest("Grant open status must be a boolean");
      error.output.payload.errorCode = "GRANT_SETTINGS_VALIDATION_FAILED";
      throw error;
    }
    this.open = open;
  }
}
