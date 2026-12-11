import Boom from "@hapi/boom";
import { fieldError } from "../requirement-form.js";
import { refusal, requirementErrorCodes } from "../requirement-refusals.js";

const { INVALID_REQUIREMENT_NOTE } = requirementErrorCodes;

const NOTE_MAX_LENGTH = 500;

const DEFAULT_COMMENT = {
  label: "Reason for change",
  helpText: null,
  mandatory: false,
};

// How one kind of change asks for the reason it is made: as the grant
// configures its comment, else the default optional box. A comment configured
// as null asks for none.
export class ChangeReason {
  #comment;

  constructor(comment) {
    this.#comment =
      comment === undefined
        ? DEFAULT_COMMENT
        : comment && { ...comment, helpText: comment.helpText ?? null };
  }

  // What the form asks, or null when it asks for no reason.
  get comment() {
    return this.#comment;
  }

  // The note's problem as a form problem, or null. A note given where no
  // form asks for one is refused outright.
  problem(note) {
    if (this.#comment === null) {
      return note === undefined ? null : this.#notAsked();
    }

    if (!note?.trim()) {
      return this.#comment.mandatory
        ? refusal(
            Boom.badData("A reason is required"),
            INVALID_REQUIREMENT_NOTE,
            fieldError("note", "required"),
          )
        : null;
    }

    return note.length > NOTE_MAX_LENGTH
      ? refusal(
          Boom.badData("The note is too long"),
          INVALID_REQUIREMENT_NOTE,
          fieldError("note", "tooLong", { maxLength: NOTE_MAX_LENGTH }),
        )
      : null;
  }

  #notAsked() {
    throw refusal(
      Boom.badData("This change takes no reason"),
      INVALID_REQUIREMENT_NOTE,
    );
  }
}
