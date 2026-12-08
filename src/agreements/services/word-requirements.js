import Boom from "@hapi/boom";
import { loadPinnedRequirementsDefinition } from "../use-cases/load-requirements-definition.js";

const templateOf = (definition, code, requirement) => {
  const template = definition.findTemplate(requirement.templateCode);

  if (!template) {
    throw Boom.badImplementation(
      `Requirement "${requirement.id}" template "${requirement.templateCode}" is not in requirements definition ${code}@${requirement.templateConfigVersion}`,
    );
  }

  return template;
};

// The definition a requirement was recorded from, at the version it was, with
// its template.
export const pinnedDefinition = async (code, requirement) => {
  const definition = await loadPinnedRequirementsDefinition({
    code,
    configVersion: requirement.templateConfigVersion,
  });

  return { definition, template: templateOf(definition, code, requirement) };
};

// A requirement as it reads: what it stores, with its wording and the copy of
// the template it was recorded from, in the order a stored one used to hold
// them.
const toWordedRequirement = (requirement, definition, template) => {
  const category = definition.categoryOf(template);
  const { text, components } = requirement.wordingWith(template);
  const document = requirement.toDocument();

  return {
    id: document.id,
    revision: document.revision,
    templateCode: document.templateCode,
    templateConfigVersion: document.templateConfigVersion,
    referenceCode: template.referenceCode ?? null,
    categoryCode: category.code,
    categoryLabel: category.label,
    categoryOrder: category.order,
    order: template.order,
    title: template.title,
    subjectRefs: document.subjectRefs,
    origin: document.origin,
    mandatory: document.mandatory,
    allowMultiple: document.allowMultiple,
    editable: document.editable,
    included: document.included,
    status: document.status,
    parameterValues: document.parameterValues,
    text,
    components,
    lastModifiedBy: document.lastModifiedBy,
    lastModifiedAt: document.lastModifiedAt,
    changeHistory: document.changeHistory,
    ...(document.splitFromId !== undefined && {
      splitFromId: document.splitFromId,
    }),
  };
};

// Each requirement beside the definition and template it was recorded from,
// and as it reads. Each pinned definition is loaded once.
export const wordRequirements = async (code, requirements) => {
  const versions = [
    ...new Set(requirements.map((r) => r.templateConfigVersion)),
  ];
  const definitions = new Map(
    await Promise.all(
      versions.map(async (version) => [
        version,
        await loadPinnedRequirementsDefinition({
          code,
          configVersion: version,
        }),
      ]),
    ),
  );

  return requirements.map((requirement) => {
    const definition = definitions.get(requirement.templateConfigVersion);
    const template = templateOf(definition, code, requirement);

    return {
      requirement,
      definition,
      template,
      worded: toWordedRequirement(requirement, definition, template),
    };
  });
};

// The agreement as its pages and page processes read it, with each
// requirement worded. One without requirements is read as it is.
export const wordAgreement = async (agreement) => {
  if (!agreement.requirements?.length) {
    return agreement;
  }

  const worded = await wordRequirements(agreement.code, agreement.requirements);

  return {
    ...agreement,
    requirements: worded.map((entry) => entry.worded),
  };
};
