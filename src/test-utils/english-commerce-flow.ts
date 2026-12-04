import { createTranslator } from 'next-intl';
import type { CommerceFlowContext } from '@/libs/commerce/flow-copy';
import messages from '../../messages/en-US.json';

export const englishCommerceFlow: CommerceFlowContext = {
  locale: 'en-US',
  text: createTranslator({ locale: 'en-US', messages: messages.CommerceFlow as Record<string, string> }),
};

export const englishPaymentCopy: CommerceFlowContext = {
  locale: 'en-US',
  text: createTranslator({ locale: 'en-US', messages }) as CommerceFlowContext['text'],
};
