import eslintConfigPrettier from "eslint-config-prettier/flat";
import eslintPluginImportX from "eslint-plugin-import-x";
import neostandard from "neostandard";

export default [
  ...neostandard({
    env: ["node"],
  }),
  eslintConfigPrettier,
  {
    files: ["src/**/*"],
    plugins: {
      "import-x": eslintPluginImportX,
    },
    rules: {
      "func-style": ["error", "expression"],
      "no-console": "error",
      complexity: ["error", { max: 8 }],
      "import-x/extensions": ["error", { js: "always", json: "always" }],
      "import-x/no-unresolved": "error",
      "import-x/named": "error",
      "import-x/default": "error",
      "import-x/export": "error",
      "import-x/no-default-export": "error",
      "import-x/no-mutable-exports": "error",
      "import-x/no-duplicates": "error",
      "import-x/no-useless-path-segments": "error",
      "import-x/no-cycle": "error",
      "import-x/no-extraneous-dependencies": [
        "error",
        {
          devDependencies: [
            "src/**/*.test.js",
            "src/**/__mocks__/**",
            "test/**",
          ],
        },
      ],
      "import-x/no-restricted-paths": [
        "error",
        {
          zones: [
            {
              target: "**/models/**/!(*.test).js",
              from: [
                "**/routes/**",
                "**/subscribers/**",
                "**/use-cases/**",
                "**/services/**",
                "**/repositories/**",
              ],
              message:
                "Models should not import routes, subscribers, use cases, services or repositories",
            },
            {
              target: "**/repositories/**/!(*.test).js",
              from: [
                "**/routes/**",
                "**/subscribers/**",
                "**/use-cases/**",
                "**/services/**",
              ],
              message:
                "Respositories should not import routes, subscribers, use cases, services or models",
            },
            {
              target: "**/routes/**/!(*.test).js",
              from: ["src/**/**"],
              except: [
                "**/use-cases/**",
                "**/services/**",
                "**/schemas/**",
                "**/common/logger.js",
                "**/view-models/**",
              ],
              message:
                "Routes should only import use cases, services, schemas and view models",
            },
            {
              target: "**/subscribers/**/!(*.test).js",
              from: ["src/**/**"],
              except: [
                "**/use-cases/**",
                "**/services/**",
                "**/schemas/**",
                "**/common/**",
                "**/repositories/**",
              ],
              message:
                "Subscribers should only import use cases, services and schemas",
            },
            {
              target: "**/use-cases/**/!(*.test).js",
              from: ["src/**/**"],
              except: [
                "**/events/**",
                "**/common/**",
                "**/repositories/**",
                "**/models/**",
                "**/use-cases/**",
                "**/commands/**",
                "**/services/**",
                "**/agreements/testing.js",
                "**/grant-admin/explore/**",
              ],
              message:
                "Use cases should only import services, commands, repositories, models, events, publishers, Explore and common",
            },
            {
              target: "src/{agreements,grants,payments}/**/!(*.test).js",
              from: [
                "**/events/models/outbox.js",
                "**/events/repositories/outbox.repository.js",
              ],
              message:
                "Producer modules must persist publications through saveEvents. " +
                "Outbox construction and repositories belong to the Events module.",
            },
            {
              target: "**/publishers/**/!(*.test).js",
              from: ["src/**/**"],
              except: ["**/common/**", "**/events/**", "**/commands/**"],
              message: "Publishers should only import common and events",
            },
            {
              target: "**/view-models/**/!(*.test).js",
              from: ["src/**/**"],
              except: ["**/view-models/**"],
              message: "View models should only import other view models",
            },
            {
              target: "**/services/**/!(*.test).js",
              from: ["src/**/**"],
              except: [
                "**/events/**",
                "**/common/**",
                "**/repositories/**",
                "**/publishers/**",
                "**/services/**",
                "**/use-cases/**",
                "**/models/**",
              ],
              message:
                "Services should only import repositories, use-cases, events, publishers and common",
            },
            {
              // The shared events domain: what an event IS, in one place, for
              // the pollers and the admin surface alike. It may reach DOWN to
              // infrastructure and no further - a domain module that imported
              // a context would tie every context to that one, which is the
              // coupling moving it out of `common` was meant to end.
              //
              // Note `**/events/**` in the layer exceptions above now matches
              // both this module and each context's own `events/` folder.
              // Both are event vocabulary a use case may legitimately read.
              target: "src/events/**/!(*.test).js",
              from: ["src/**/**"],
              except: ["**/common/**", "**/events/**"],
              message:
                "The events domain may only import common infrastructure. " +
                "See docs/MODULE_BOUNDARIES.md.",
            },
            ...["agreements", "grants", "payments"].map((module) => ({
              target: `src/${module}/explore/**/!(*.test).js`,
              from: ["src/**/**"],
              except: ["**/src/common/**", `**/src/${module}/**`],
              message:
                "An Explore source may only import its own module and common. " +
                "See docs/MODULE_BOUNDARIES.md.",
            })),
            {
              target: "src/grant-admin/**/!(*.test).js",
              from: ["src/{agreements,events,grants,payments}/explore/**"],
              message:
                "Grant Admin reads Explore sources only through " +
                "common/explore-sources/registry.js. See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "src/grant-admin/**/!(*.test).js",
              from: ["src/{agreements,events,grants,payments}/lists/**"],
              message:
                "Grant Admin reads list groups only through " +
                "common/list-groups/registry.js. See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "src/common/**/!(*.test).js",
              from: [
                "src/agreements/**",
                "src/auth/**",
                "src/events/**",
                "src/grant-admin/**",
                "src/grants/**",
                "src/payments/**",
                "src/test-endpoints/**",
              ],
              message:
                "Common infrastructure must not import a domain or adapter module. " +
                "Move shared domain concepts to their owning module.",
            },
            {
              target: "**/agreements/**/!(*.test).js",
              from: ["**/grants/**"],
              message:
                "Agreements must not import Grants or Application domain internals directly. " +
                "Use HTTP APIs, events, commands, or inbox/outbox records as integration seams. " +
                "See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "**/grants/**/!(*.test).js",
              from: ["**/payments/**"],
              message:
                "Grants must not import Payments. Use registered definition checks " +
                "or durable events. See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "**/grants/**/!(*.test).js",
              from: ["**/agreements/**"],
              except: [
                "**/agreements/use-cases/load-entitlement-reference-context.js",
                "**/agreements/events/agreement-status-updated.event.js",
                "**/agreements/use-cases/compile-agreement-definition.js",
              ],
              message:
                "Grants may only enter Agreements through its reviewed entitlement reference-context query, " +
                "status event contract and definition check. See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "**/grant-admin/**/!(*.test).js",
              from: ["**/grants/**"],
              except: [
                "**/grants/services/entitlement.service.js",
                "**/grants/services/claims.service.js",
                "**/grants/services/application-read.service.js",
                "**/grants/services/allow-list.service.js",
                "**/grants/services/grant-settings.service.js",
                "**/grants/services/config-version.service.js",
                "**/grants/services/requirements-access.service.js",
              ],
              message:
                "Grant Admin may only enter Grants through its reviewed application services. " +
                "See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "**/grant-admin/**/!(*.test).js",
              from: ["**/auth/**"],
              except: ["**/auth/services/api-client.service.js"],
              message:
                "Grant Admin may only enter Auth through its API client service. " +
                "See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "**/grant-admin/**/!(*.test).js",
              from: ["**/agreements/**"],
              except: [
                "**/agreements/services/agreement-requirements.service.js",
              ],
              message:
                "Grant Admin may only enter Agreements through its reviewed requirements service. " +
                "See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "**/payments/**/!(*.test).js",
              from: ["src/agreements/**", "src/grants/**"],
              message:
                "Payments must not import Agreements or Grants domain internals directly. " +
                "Payments handles producer-owned events and knows nothing about the " +
                "modules that source a Payment. See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "**/agreements/**/!(*.test).js",
              from: ["**/payments/**"],
              message:
                "Agreements must not import Payments. Use durable events. " +
                "See docs/MODULE_BOUNDARIES.md.",
            },
            {
              target: "**/test-endpoints/**/!(*.test).js",
              from: ["**/agreements/**"],
              except: ["**/agreements/testing.js"],
              message:
                "Test Endpoints may only enter Agreements through its documented QA adapter. " +
                "See docs/MODULE_BOUNDARIES.md.",
            },
          ],
        },
      ],
    },
  },
];
