import Boom from "@hapi/boom";
import {
  byOpeningTime,
  isStoredWindow,
  newWindowId,
  validateNewWindow,
  windowStatus,
} from "./grant-window.js";

const hasGrantCode = (document) =>
  typeof document.grantCode === "string" &&
  document.grantCode.trim().length > 0;

const isRevision = (value) => Number.isSafeInteger(value) && value >= 0;

const isWellFormed = (document) =>
  Boolean(document) &&
  hasGrantCode(document) &&
  typeof document.open === "boolean" &&
  (document.revision === undefined || isRevision(document.revision)) &&
  hasValidWindows(document);

const hasValidWindows = ({ windows }) =>
  windows === undefined ||
  (Array.isArray(windows) && windows.every(isStoredWindow));

const windowRepresentation = (window, now) => ({
  id: window.id,
  name: window.name,
  opensAt: window.opensAt.toISOString(),
  closesAt: window.closesAt.toISOString(),
  status: windowStatus(window, now),
});

export const windowNotFound = () => {
  return Boom.notFound("Grant window not found", {
    auditCode: "GRANT_WINDOW_NOT_FOUND",
  });
};

export const settingsChanged = (current) => {
  const error = Boom.conflict("Grant settings have changed");
  error.output.payload.errorCode = "GRANT_SETTINGS_CHANGED";
  error.output.payload.details = { current: current.toRepresentation() };
  return error;
};

export class GrantSettings {
  constructor({ grantCode, open, revision = 0, windows = [] }) {
    this.grantCode = grantCode;
    this.setOpen(open);
    this.revision = revision;
    this.windows = [...windows].sort(byOpeningTime);
  }

  static fromDocument(document) {
    if (!isWellFormed(document)) {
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
      windows: this.windows.map((window) => ({ ...window })),
    };
  }

  // The API shape: instants as ISO strings, with each window's status as at now.
  toRepresentation(now = new Date()) {
    return {
      grantCode: this.grantCode,
      open: this.open,
      revision: this.revision,
      windows: this.windows.map((window) => windowRepresentation(window, now)),
    };
  }

  // Throws 404 when there is no such window, whatever its status.
  findWindow(windowId) {
    const window = this.windows.find(({ id }) => id === windowId);
    if (!window) {
      throw windowNotFound();
    }
    return window;
  }

  windowRepresentation(windowId, now = new Date()) {
    return windowRepresentation(this.findWindow(windowId), now);
  }

  removeWindow(windowId) {
    const window = this.findWindow(windowId);
    this.windows = this.windows.filter(({ id }) => id !== windowId);
    return window;
  }

  // The window is left out of its own overlap check; its id stays the same.
  changeWindow(windowId, candidate) {
    const current = this.findWindow(windowId);
    const others = this.windows.filter((window) => window !== current);
    const changed = { id: current.id, ...validateNewWindow(candidate, others) };
    this.windows = [...others, changed].sort(byOpeningTime);
    return changed;
  }

  addWindow(candidate) {
    const window = {
      id: newWindowId(),
      ...validateNewWindow(candidate, this.windows),
    };
    this.windows = [...this.windows, window].sort(byOpeningTime);
    return window;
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
