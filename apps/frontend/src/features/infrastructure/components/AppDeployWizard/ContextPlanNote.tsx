import { errorMessage } from '../../../../api/client';
import type { DeployPlan } from '../../api/deployments';
import ReadFailed from '../../../../shared/components/ReadFailed';

export interface ContextPlanNoteProps {
  plan: DeployPlan | undefined;
  failure: unknown;
  retry: () => void;
}

export function ContextPlanNote({ plan, failure, retry }: ContextPlanNoteProps) {
  if (failure) return <ReadFailed className="mt-2" unread={{ what: 'plan of the context that fits', error: failure, retry }} said={`Koala could not plan the context that fits: ${errorMessage(failure)}`} />;
  const context = plan?.context;
  if (!context) return null;
  if (!context.fits) return <p className="text-[11px] text-red-400 mt-2" role="alert">{context.reason}</p>;
  if ('noContext' in context) return <p className="text-[11px] text-blue-400 mt-2">{context.reason}</p>;
  return (
    <div className="text-[11px] text-blue-400 mt-2 space-y-1">
      <p className="font-bold">{`Context: up to ${context.maxContext} tokens, planned for this machine`}</p>
      <p className="text-slate-400">{context.reason}</p>
    </div>
  );
}
