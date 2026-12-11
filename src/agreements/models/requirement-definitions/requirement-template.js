import {
  countMissingValues,
  defaultParameterValues,
  findMissingValueFields,
  findSelectKey,
  missingParameterKeys,
  parameterFieldsInOrder,
  renderRequirement,
  wordParameterValues,
  wordRequirement,
} from "./word-requirement.js";

// One clause of a requirements definition, and what it words from the values
// an operator gives it.
export class RequirementTemplate {
  #editable;

  constructor({
    code,
    referenceCode,
    category,
    title,
    description,
    order,
    scope,
    condition,
    mandatory,
    includedByDefault,
    allowMultiple,
    editable,
    components,
    parameters,
  }) {
    this.code = code;
    this.referenceCode = referenceCode;
    this.category = category;
    this.title = title;
    this.description = description;
    this.order = order;
    this.scope = scope;
    this.condition = condition;
    this.mandatory = mandatory;
    this.includedByDefault = includedByDefault;
    this.allowMultiple = allowMultiple;
    this.components = components;
    this.parameters = parameters;
    this.#editable = editable;
    Object.freeze(this);
  }

  get scopeLevel() {
    return this.scope.level;
  }

  get isAgreementWide() {
    return this.scope.level === "agreement";
  }

  // A template with no `editable` can be edited while it has parameters.
  get isEditable() {
    return this.#editable ?? Object.keys(this.parameters).length > 0;
  }

  get isAddable() {
    return !this.mandatory && (!this.includedByDefault || this.allowMultiple);
  }

  word(parameterValues) {
    return wordRequirement(this, parameterValues);
  }

  // Stored values, which were checked when saved.
  render(parameterValues) {
    return renderRequirement(this, parameterValues);
  }

  wordValues(parameterValues) {
    return wordParameterValues(this, parameterValues);
  }

  defaultValues() {
    return defaultParameterValues(this.parameters);
  }

  missingKeys(parameterValues) {
    return missingParameterKeys(this.parameters, parameterValues);
  }

  selectKeyOf(key) {
    return findSelectKey(this.parameters, key);
  }

  missingFields(parameterValues) {
    return findMissingValueFields(this, parameterValues);
  }

  countMissing(parameterValues) {
    return countMissingValues(this, parameterValues);
  }

  fieldsInOrder() {
    return parameterFieldsInOrder(this.parameters);
  }
}
