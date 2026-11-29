import { AsyncLocalStorage } from 'node:async_hooks';
type Context = { storyId?: number; creditReference?: string; analysisAttemptId?: string };
const scope = new AsyncLocalStorage<Context>();
export const financeContext = () => scope.getStore() ?? {};
export const withFinanceContext = <T>(context: Context, action: () => T): T =>
	scope.run({ ...financeContext(), ...context }, action);
export function updateFinanceContext(context: Context) {
	const current = scope.getStore();
	if (current) Object.assign(current, context);
}
