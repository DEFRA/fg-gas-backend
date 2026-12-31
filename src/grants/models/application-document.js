import { toRefs } from "../../common/buckets/refs.js";

export const applicationRefs = ({ clientRef, identifiers, agreements }) => {
  const { sbi, frn, crn } = { ...identifiers };

  return toRefs([
    ["ref", clientRef],
    ["sbi", sbi],
    ["frn", frn],
    ["crn", crn],
    ...Object.keys({ ...agreements }).map((number) => ["agreement", number]),
  ]);
};

export const seriesRefs = (clientRefs) =>
  toRefs(clientRefs.map((clientRef) => ["ref", clientRef]));

const toVersionDocument = (version) => ({
  version: version.version,
  source: version.source,
  submittedAt: version.submittedAt,
  configVersion: version.configVersion,
  answers: version.answers,
  ...(version.supersededAt && { supersededAt: version.supersededAt }),
});

const toPhaseDocuments = (phases) =>
  (phases ?? []).map((phase) => ({
    code: phase.code,
    versions: phase.versions.map(toVersionDocument),
  }));

export class ApplicationDocument {
  constructor(application) {
    this.currentPhase = application.currentPhase;
    this.currentStage = application.currentStage;
    this.currentStatus = application.currentStatus;
    this.clientRef = application.clientRef;
    this.code = application.code;
    this.originalConfigVersion = application.originalConfigVersion;
    this.currentConfigVersion = application.currentConfigVersion;
    this.createdAt = application.createdAt;
    this.updatedAt = application.updatedAt;
    this.submittedAt = application.submittedAt;
    this.identifiers = application.identifiers;
    this.metadata = application.metadata;
    this.phases = toPhaseDocuments(application.phases);
    this.agreements = application.agreements;
    this.refs = applicationRefs(application);
  }
}
