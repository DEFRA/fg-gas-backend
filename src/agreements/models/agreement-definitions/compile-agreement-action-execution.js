import { AgreementLifecycle } from "../agreement-lifecycle.js";

export const compileAgreementActionExecution = (
  definition,
  { runProcesses },
) => {
  const lifecycle = new AgreementLifecycle(definition);

  return async ({ agreement, actionName, values, execution }) => {
    const action = agreement.assertCanTransition(lifecycle, actionName);
    const processResult = await runProcesses({
      location: {
        type: "transition",
        state: agreement.state,
        transition: actionName,
      },
      context: {
        agreement,
        transition: { values },
        execution,
      },
    });

    return {
      agreement: agreement.transition({
        lifecycle,
        actionName,
        transitionedAt: execution.executedAt,
        values: processResult.agreementValues,
        configVersion:
          action.transition.target === "accepted"
            ? definition.configVersion
            : undefined,
      }),
      commitOperations: processResult.commitOperations,
    };
  };
};
