'use client';

import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { CHAT_BODY_MAX_BYTES } from '@/config/chat';
import { ChatController, isStoreThreadRefusal } from '@/controllers/chat/chat';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { utf8Bytes } from '@/libs/chat/encoding';
import { isAbortError } from '@/libs/error/error.utils';
import { Logger } from '@/libs/logger/logger';
import type { ChatContext } from '@/models/chat/chat.schema';
import { toast } from '@/molecules/Toaster/toast';
import { chatComposerDefaults, chatComposerFormSchema, type ChatComposerFormValues } from './useChatComposerForm.types';

/**
 * The message composer. `submit()` queues the message (it appears in the
 * thread at once) and resolves `true`; delivery continues in the background.
 */
export function useChatComposerForm(peerPubky: string, context?: ChatContext) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('useChatComposerForm');
  const form = useForm<ChatComposerFormValues>({
    resolver: useLocalizedFormResolver(chatComposerFormSchema),
    defaultValues: chatComposerDefaults,
    mode: 'onSubmit',
  });

  const submit = async (): Promise<boolean> => {
    let sent = false;
    await form.handleSubmit(async (values) => {
      try {
        await ChatController.commitSendMessage({ peerPubky, body: values.body, context });
        form.reset(chatComposerDefaults);
        sent = true;
      } catch (error) {
        if (isAbortError(error)) return;
        if (isStoreThreadRefusal(error)) {
          toast({ variant: 'error', description: productText('messagesAboutSellingArenTAvailableHere') });
          return;
        }
        Logger.warn('Chat message could not be queued', { error });
        toast({ variant: 'error', title: ui('couldNotSend'), description: ui('tryAgainInAMoment') });
      }
    })();
    return sent;
  };

  const body = useWatch({ control: form.control, name: 'body' });
  const bytesUsed = utf8Bytes(body ?? '');

  return {
    form,
    submit,
    bytesUsed,
    isOverLimit: bytesUsed > CHAT_BODY_MAX_BYTES,
  };
}
