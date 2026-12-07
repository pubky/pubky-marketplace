'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { ConnectorsController } from '@/controllers/connectors/connectors';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { type ConnectorConnection, connectorErrorMessage } from '@/libs/commerce/connectors';
import { toast } from '@/molecules/Toaster/toast';
import {
  type ReplaceCredentialsFormData,
  replaceCredentialsFormDefaults,
  replaceCredentialsFormSchema,
} from './useReplaceStoreCredentials.types';

export type UseReplaceStoreCredentialsResult = {
  form: UseFormReturn<ReplaceCredentialsFormData>;
  /** Overwrites the sealed pair; resolves true when the service accepted it. */
  submit: () => Promise<boolean>;
  reset: () => void;
  isWorking: boolean;
};

/**
 * Replace credentials for one connection: a Shopify Client ID and secret, or a
 * WooCommerce key pair. The new pair is sent once and cleared from the form.
 */
export function useReplaceStoreCredentials(
  connection: Pick<ConnectorConnection, 'id' | 'provider'> | null,
  onReplaced?: () => void | Promise<void>,
): UseReplaceStoreCredentialsResult {
  const refusalText = useTranslations('ConnectorRefusals');
  const errorText = useTranslations('StoreConnectionErrors');
  const ui = useTranslations('useReplaceStoreCredentials');
  const [isWorking, setIsWorking] = useState(false);
  const form = useForm<ReplaceCredentialsFormData>({
    resolver: useLocalizedFormResolver(replaceCredentialsFormSchema),
    defaultValues: replaceCredentialsFormDefaults,
    mode: 'onChange',
  });

  const submit = async (): Promise<boolean> => {
    if (!connection) return false;
    let ok = false;
    await form.handleSubmit(async (data) => {
      setIsWorking(true);
      try {
        await ConnectorsController.commitReplaceCredentials(connection, { first: data.first, second: data.second });
        form.reset(replaceCredentialsFormDefaults);
        ok = true;
        toast({ description: ui('keysReplacedCheckTheConnectionToConfirmThey') });
        await onReplaced?.();
      } catch (error) {
        form.reset(replaceCredentialsFormDefaults);
        toast({
          variant: 'error',
          title: ui('couldNotReplaceTheKeys'),
          description: connectorErrorMessage(error, errorText('oldKeys'), refusalText),
        });
      } finally {
        setIsWorking(false);
      }
    })();
    return ok;
  };

  const reset = () => form.reset(replaceCredentialsFormDefaults);

  return { form, submit, reset, isWorking };
}
