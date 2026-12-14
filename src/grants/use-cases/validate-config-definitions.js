import { fetchConfigFile } from "../../common/s3-client.js";
import { checkConfigDefinition } from "./check-config-definition.js";

// Run before the version is recorded, so a definition nothing can use never becomes
// something a grant, agreement or payment later resolves to. Stops at the first failure.
// The error keeps its own type, so the caller can still tell a bad definition from a bad
// S3.
export const validateConfigDefinitions = async ({
  grantCode,
  version,
  s3Bucket,
  s3Keys,
}) => {
  for (const definitionType of ["agreement", "payment", "requirements"]) {
    const s3Key = s3Keys[definitionType];

    if (s3Key) {
      checkConfigDefinition({
        definitionType,
        definition: await fetchConfigFile(s3Bucket, s3Key),
        grantCode,
        version,
      });
    }
  }
};
