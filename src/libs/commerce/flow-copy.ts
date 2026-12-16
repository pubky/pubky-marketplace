/** The active interface locale and its checkout/order messages, passed into pure display helpers. */
export interface CommerceFlowContext {
  locale: string;
  text: (key: string, values?: Record<string, string | number>) => string;
}
