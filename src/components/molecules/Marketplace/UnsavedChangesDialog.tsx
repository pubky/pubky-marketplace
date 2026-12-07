'use client';

import { useTranslations } from 'next-intl';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/atoms/AlertDialog/AlertDialog';

/** Asks before a click takes the seller away from a form with unsaved edits. */
export function UnsavedChangesDialog({
  open,
  subject,
  onStay,
  onLeave,
}: {
  open: boolean;
  /** What would be lost, e.g. "storefront". */
  subject: string;
  onStay: () => void;
  onLeave: () => void;
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('UnsavedChangesDialog');
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onStay()}>
      <AlertDialogContent data-testid="unsaved-changes-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{productText('leaveWithoutSaving')}</AlertDialogTitle>
          <AlertDialogDescription>
            {ui('youHaveUnsavedChangesToYour')} {subject}
            {ui('ifYouLeaveNowTheyWillBeLost')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{productText('keepEditing')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onLeave}>
            {productText('discardChanges')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
