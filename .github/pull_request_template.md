## Changes

<!-- What changed and why. Link the FGP ticket. -->

## Sensitive data check (required)

- [ ] No personal data (names, emails, NI numbers, phone numbers, addresses, SBI/CRN/FRN of real customers) in code, tests, fixtures, docs, logs or screenshots
- [ ] No secrets, tokens, private keys, connection strings or webhook URLs. Real values are injected from config or secret stores
- [ ] Test data is synthetic: `example.com` emails, Ofcom drama numbers (`07700 900xxx`), and obviously fake IDs (for example SBI `900xxxxxx`)
- [ ] No internal hostnames, account IDs or IP ranges beyond what the code needs
- [ ] Screenshots, HARs and log extracts are redacted
- [ ] PR title, description and comments contain no real data (including pasted API responses)
- [ ] AI-generated code and test data have been checked for real-looking data or credentials

See [CONTRIBUTING.md](https://github.com/DEFRA/fg-gas-backend/blob/main/CONTRIBUTING.md) for reviewer guidance and safe use of AI assistants.
