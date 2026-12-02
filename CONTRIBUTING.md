# Contributing

## Sensitive data in code review

Review the whole change, including fixtures, snapshots, seed data, compose files, docs and workflow files, not just source files.

Treat anything that looks real as real. If you are unsure whether an SBI, CRN, FRN or email is synthetic, ask.

Don't bypass push protection unless you are certain it is a false positive. If it is, record why in the PR.

Removing data in a later commit doesn't remove it from history. Escalate instead of fixing forward.

Check PR descriptions and comments as well as the diff. Pasted payloads can carry identifiers.

## Safe use of AI assistants

Never paste personal data, real customer data, real SBI, CRN or FRN values, tokens or `.env` contents into prompts.

Use synthetic examples when asking for help with a data shape.

Check AI-generated fixtures and test data before committing. Models can reproduce real-looking identifiers.

Don't share raw logs, HARs or database extracts with an assistant unless they are redacted.

## If you find something

**Secret or credential**: treat it as compromised, rotate it, and follow the [credential exposure process](https://defra.github.io/software-development-standards/processes/credential_exposure/).

**Personal data**: report it immediately through the Defra incident reporting process. Don't report to the ICO yourself. Making the repo private or deleting it doesn't fix it.

## References

- [Open code and data protection standards](https://defra.github.io/software-development-standards/standards/open_code_data_protection_standards/)
- [GitHub Copilot guide](https://defra.github.io/software-development-standards/guides/github_copilot/)
- [Credential exposure process](https://defra.github.io/software-development-standards/processes/credential_exposure/)
