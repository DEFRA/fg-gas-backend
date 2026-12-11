import Boom from "@hapi/boom";
import jsonata from "jsonata";
import { isDeepStrictEqual } from "node:util";
import { resolveCondition } from "../../../common/resolve-refs.js";
import { Requirement } from "../requirement.js";
import { ChangeReason } from "./change-reason.js";
import { RequirementTemplate } from "./requirement-template.js";
import { validateRequirementsDefinition } from "./validate-requirements-definition.js";

const JSONATA_PREFIX = "jsonata:";

const deepFreeze = (value) => {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

const SUBJECT_KINDS = ["action", "item"];

const CHANGE_KINDS = ["edit", "add", "split", "remove", "restore"];

const subjectsOf = (agreement, level) =>
  ({ action: agreement.actions, item: agreement.items })[level];

const groupByCode = (subjects) => [
  ...subjects
    .reduce((groups, subject) => {
      groups.set(subject.code, [...(groups.get(subject.code) ?? []), subject]);
      return groups;
    }, new Map())
    .values(),
];

const fallbackLabel = ({ id, code, description }) =>
  description ? `${code} — ${description} (${id})` : `${code} (${id})`;

// A gas/requirements.json as the runtime reads it: the catalogue of clauses an
// agreement's requirements are drawn from.
export class RequirementsDefinition {
  #definition;
  #categories;
  #templates;

  // The grant code and configVersion come from the config catalog, never the file.
  static fromPublished(rawDefinition, code, version) {
    if (rawDefinition?.code !== code) {
      throw Boom.badImplementation(
        `Requirements definition code "${rawDefinition?.code}" does not match "${code}"`,
      );
    }

    if (rawDefinition.configVersion !== undefined) {
      throw Boom.badImplementation(
        `Requirements definition "${code}" must not declare configVersion; it is applied from the config catalog`,
      );
    }

    return new RequirementsDefinition({
      ...rawDefinition,
      configVersion: version,
    });
  }

  constructor(definition) {
    this.#definition = deepFreeze(validateRequirementsDefinition(definition));
    this.#categories = new Map(
      this.#definition.categories.map((category) => [category.code, category]),
    );
    this.#templates = this.#definition.templates
      .map((template) => new RequirementTemplate(template))
      .toSorted(
        (a, b) =>
          this.#categories.get(a.category).order -
            this.#categories.get(b.category).order ||
          a.order - b.order ||
          a.code.localeCompare(b.code),
      );
  }

  get code() {
    return this.#definition.code;
  }

  get configVersion() {
    return this.#definition.configVersion;
  }

  get categories() {
    return this.#definition.categories.toSorted((a, b) => a.order - b.order);
  }

  // In the order requirements are seeded and listed.
  get templates() {
    return this.#templates;
  }

  reasonFor(kind) {
    return new ChangeReason(this.#definition.comments?.[kind]);
  }

  // What each kind of change asks for its reason; null where it asks none.
  get reasonComments() {
    return Object.fromEntries(
      CHANGE_KINDS.map((kind) => [kind, this.reasonFor(kind).comment]),
    );
  }

  findTemplate(templateCode) {
    return this.#templates.find(({ code }) => code === templateCode) ?? null;
  }

  categoryOf(template) {
    return this.#categories.get(template.category);
  }

  // The subjects a template scoped to actions or items may cover, in agreement
  // order, after its scope and condition.
  async eligibleSubjects(template, agreement) {
    const codes = template.scope.match?.codes;
    const candidates = subjectsOf(agreement, template.scope.level).filter(
      (subject) => !codes || codes.includes(subject.code),
    );
    const matches = await Promise.all(
      candidates.map((subject) =>
        this.#meetsCondition(template, agreement, subject),
      ),
    );

    return candidates.filter((_, index) => matches[index]);
  }

  // Whether an agreement-wide template's condition holds for the agreement.
  async appliesToAgreement(template, agreement) {
    return this.#meetsCondition(template, agreement, null);
  }

  async #meetsCondition(template, agreement, subject) {
    return (
      template.condition === undefined ||
      resolveCondition(template.condition, {
        context: { agreement, subject },
      })
    );
  }

  async #seedCohorts(template, agreement) {
    if (template.isAgreementWide) {
      return (await this.appliesToAgreement(template, agreement)) ? [[]] : [];
    }

    const subjects = await this.eligibleSubjects(template, agreement);
    const cohorts = template.scope.deduplicateByCode
      ? groupByCode(subjects)
      : subjects.map((subject) => [subject]);

    return cohorts.map((cohort) => cohort.map(({ id }) => id));
  }

  // Every included-by-default template's requirements for a new agreement,
  // numbered on from the agreement's last requirement identity.
  async seedRequirements(agreement, firstOrdinal) {
    const templates = this.#templates.filter(
      ({ includedByDefault }) => includedByDefault,
    );
    const subjectRefsLists = await Promise.all(
      templates.map((template) => this.#seedCohorts(template, agreement)),
    );
    const cohorts = templates.flatMap((template, index) =>
      subjectRefsLists[index].map((subjectRefs) => ({ template, subjectRefs })),
    );

    return cohorts.map(({ template, subjectRefs }, index) =>
      this.newRequirement({
        template,
        id: `requirement:${firstOrdinal + index}`,
        subjectRefs,
        origin: "seeded",
        parameterValues: template.defaultValues(),
      }),
    );
  }

  newRequirement({ template, id, subjectRefs, origin, parameterValues }) {
    return Requirement.fromTemplate({
      template,
      configVersion: this.configVersion,
      id,
      subjectRefs,
      origin,
      parameterValues,
    });
  }

  // Each action and item, labelled for an operator choosing between subjects.
  async labelSubjects(agreement) {
    const kinds = [
      ["action", agreement.actions],
      ["item", agreement.items],
    ];
    const subjects = kinds.flatMap(([kind, entries]) =>
      entries.map((subject) => ({ kind, subject })),
    );
    const described = await Promise.all(
      subjects.map(async ({ kind, subject }) => ({
        label: await this.#labelSubject(kind, agreement, subject),
        location: await this.#locateSubject(kind, agreement, subject),
      })),
    );

    return subjects.map(({ subject }, index) => ({
      ref: subject.id,
      code: subject.code,
      description: subject.description ?? null,
      ...described[index],
    }));
  }

  // The kinds of the given subjects, or with none of every subject the
  // agreement has; every kind when that is none either.
  #kindsOf(agreement, subjectRefs) {
    const covers = ({ id }) =>
      subjectRefs.length === 0 || subjectRefs.includes(id);
    const kinds = SUBJECT_KINDS.filter((kind) =>
      (subjectsOf(agreement ?? {}, kind) ?? []).some(covers),
    );

    return kinds.length > 0 ? kinds : SUBJECT_KINDS;
  }

  #nounOf(kind) {
    return this.#definition.subjectLocations?.[kind]?.noun ?? null;
  }

  // What the grant calls the given subjects: the noun it gives their kind,
  // else the kind's own name. Kinds called differently are joined with "or".
  subjectNoun(agreement, subjectRefs) {
    const nouns = this.#kindsOf(agreement, subjectRefs).map(
      (kind) => this.#nounOf(kind) ?? { one: kind, other: `${kind}s` },
    );
    const distinct = nouns.filter(
      ({ one }, index) => nouns.findIndex((noun) => noun.one === one) === index,
    );

    return {
      one: distinct.map(({ one }) => one).join(" or "),
      other: distinct.map(({ other }) => other).join(" or "),
    };
  }

  // The one noun the grant gives every kind of the given subjects; null when
  // it gives them different nouns, or none.
  sharedSubjectNoun(agreement, subjectRefs) {
    const [first, ...rest] = this.#kindsOf(agreement, subjectRefs).map((kind) =>
      this.#nounOf(kind),
    );

    return first && rest.every((noun) => isDeepStrictEqual(noun, first))
      ? first
      : null;
  }

  async #locateSubject(kind, agreement, subject) {
    const expression = this.#definition.subjectLocations?.[kind]?.location;

    if (expression === undefined) {
      return null;
    }

    const location = await jsonata(
      expression.slice(JSONATA_PREFIX.length),
    ).evaluate({ agreement, subject });

    return typeof location === "string" && location.trim() !== ""
      ? location
      : null;
  }

  async #labelSubject(kind, agreement, subject) {
    const expression = this.#definition.subjectLabels?.[kind];

    if (expression === undefined) {
      return fallbackLabel(subject);
    }

    const label = await jsonata(
      expression.slice(JSONATA_PREFIX.length),
    ).evaluate({ agreement, subject });

    return typeof label === "string" && label.trim() !== ""
      ? label
      : fallbackLabel(subject);
  }
}
