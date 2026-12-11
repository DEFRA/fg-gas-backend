import Boom from "@hapi/boom";
import { AgreementLifecycle } from "../agreement-lifecycle.js";
import { generateAgreementNumber } from "../agreement-number.js";
import { requirePersistedAgreementState } from "../require-persisted-agreement-state.js";
import { agreementNotEditable } from "../requirement-refusals.js";
import { compileAgreementActionExecution } from "./compile-agreement-action-execution.js";
import { compileAgreementCreation } from "./compile-agreement-creation.js";
import { compileAgreementProcesses } from "./processes/agreement-process-runtime.js";
import { validateAgreementDefinition } from "./validate.js";

export class AgreementDefinition {
  #agreementNumberGenerator;
  #createAgreement;
  #definition;
  #executeAction;
  #runProcesses;

  constructor(definition, dependencies = {}) {
    this.#definition = validateAgreementDefinition(definition);
    const {
      generateAgreementNumber:
        agreementNumberGenerator = generateAgreementNumber,
      ...processDependencies
    } = dependencies;
    this.#agreementNumberGenerator = agreementNumberGenerator;
    this.#runProcesses = compileAgreementProcesses(
      this.#definition,
      processDependencies,
    );
    this.#createAgreement = compileAgreementCreation(this.#definition, {
      generateAgreementNumber: agreementNumberGenerator,
      runProcesses: this.#runProcesses,
    });
    this.#executeAction = compileAgreementActionExecution(this.#definition, {
      runProcesses: this.#runProcesses,
    });
  }

  // Lets a caller draw a fresh Agreement Number without re-running the
  // creation Processes and calculator calls that produced the rest of the
  // Agreement - see create-agreement.use-case.js.
  generateAgreementNumber() {
    return this.#agreementNumberGenerator({
      prefix: this.#definition.agreementNumberPrefix,
    });
  }

  get configVersion() {
    return this.#definition.configVersion;
  }

  get serviceTitle() {
    return this.#definition.serviceTitle;
  }

  async createAgreement(options) {
    return this.#createAgreement(options);
  }

  async executeAction(options) {
    return this.#executeAction(options);
  }

  getTemplates() {
    return structuredClone(this.#definition.templates ?? {});
  }

  async runPageProcesses({ agreement, page, execution }) {
    const { outputs, commitOperations } = await this.#runProcesses({
      location: { type: "page", state: agreement.state, page },
      context: { agreement, execution },
    });

    if (commitOperations.length > 0) {
      throw Boom.badImplementation(
        "Agreement page Processes produced unsupported commit operations",
      );
    }

    return { outputs };
  }

  isApplicantVisible(state) {
    return new AgreementLifecycle(this.#definition).isApplicantVisible(state);
  }

  // Answered as if the agreement did not exist, so nothing leaks a draft.
  assertApplicantVisible(state) {
    if (!this.isApplicantVisible(state)) {
      throw Boom.notFound("Agreement not found");
    }
  }

  isRequirementsEditable(state) {
    return new AgreementLifecycle(this.#definition).isRequirementsEditable(
      state,
    );
  }

  assertRequirementsCompleteIn(agreement, state) {
    new AgreementLifecycle(this.#definition).assertRequirementsCompleteIn(
      agreement,
      state,
    );
  }

  assertRequirementsEditable(state) {
    if (!this.isRequirementsEditable(state)) {
      throw agreementNotEditable(state);
    }
  }

  resolveAction({ state, action }) {
    return new AgreementLifecycle(this.#definition).resolveAction(
      state,
      action,
    );
  }

  resolveActionForStatus({ state, status }) {
    return new AgreementLifecycle(this.#definition).resolveActionForTarget(
      state,
      status,
    );
  }

  resolvePage(page) {
    const pageDefinition = this.#definition.pages[page];

    if (!pageDefinition) {
      throw Boom.notFound(
        `Unknown page "${page}" for agreement code "${this.#definition.code}"`,
      );
    }

    return structuredClone(pageDefinition);
  }

  resolvePageForState(state) {
    const stateDefinition = requirePersistedAgreementState({
      definition: this.#definition,
      state,
    });
    const pageId = stateDefinition.page;

    if (!pageId || !this.#definition.pages[pageId]) {
      throw Boom.badImplementation(
        `Agreement code "${this.#definition.code}" state "${state}" has no configured page`,
      );
    }

    return { pageId };
  }

  assertPageAllowed({ page, state }) {
    const stateDefinition = this.#definition.states[state];

    if (!stateDefinition) {
      throw Boom.notFound(
        `Unknown state "${state}" for agreement code "${this.#definition.code}"`,
      );
    }

    if (!collectAllowedPages(stateDefinition).has(page)) {
      throw Boom.forbidden(
        `Page "${page}" is not valid for agreement code "${this.#definition.code}" in state "${state}"`,
      );
    }
  }
}

const collectAllowedPages = (stateDefinition) =>
  new Set(
    [
      stateDefinition.page,
      ...Object.values(stateDefinition.on ?? {}).map((action) => action.page),
    ].filter(Boolean),
  );
