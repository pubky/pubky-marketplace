import { useRef } from 'react';
import { Container } from '@/atoms/Container/Container';
import { Textarea } from '@/atoms/Textarea/Textarea';
import { Typography } from '@/atoms/Typography/Typography';
import { FIELD_MESSAGE_CLASSES, FIELD_STATUS_CLASSES } from '@/config/forms';
import { useFieldSizingFallback } from '@/hooks/useFieldSizingFallback/useFieldSizingFallback';
import { cn } from '@/libs/utils/utils';

interface TextareaFieldProps {
  'aria-required'?: boolean;
  id?: string;
  name?: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  onClick?: () => void;
  className?: React.HTMLAttributes<HTMLDivElement>['className'];
  textareaClassName?: string;
  /** Grows with the text between the textarea's min and max height; sized from script where CSS cannot. */
  autoGrow?: boolean;
  variant?: 'default' | 'dashed';
  status?: 'default' | 'success' | 'error';
  onChange?: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onBlur?: (e: React.FocusEvent<HTMLTextAreaElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  maxLength?: number;
  rows?: number;
  maxRows?: number;
  message?: React.ReactNode;
  messageType?: 'default' | 'info' | 'alert' | 'error' | 'success';
}

export function TextareaField({
  id,
  name,
  value,
  placeholder,
  disabled = false,
  readOnly = false,
  onClick,
  className,
  textareaClassName,
  autoGrow = false,
  variant = 'default',
  'aria-required': ariaRequired,
  status = 'default',
  onChange,
  onBlur,
  onKeyDown,
  maxLength,
  rows = 4,
  message,
  messageType = status === 'error' ? 'error' : 'default',
}: TextareaFieldProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useFieldSizingFallback(textareaRef, value, autoGrow);
  const textAreaClasses = cn('h-25 px-5 py-4', textareaClassName);
  const containerClasses = cn(
    'w-full flex-1 cursor-pointer flex-row items-center gap-0 rounded-md border border-input bg-background/20 font-medium',
    variant === 'dashed' && 'border-dashed',
  );

  return (
    <>
      <Container className={cn(containerClasses, FIELD_STATUS_CLASSES[status], className)}>
        <Textarea
          ref={textareaRef}
          id={id}
          name={name}
          variant="inline"
          className={textAreaClasses}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          readOnly={readOnly}
          onClick={onClick}
          onChange={onChange}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          maxLength={maxLength}
          rows={rows}
          aria-invalid={status === 'error'}
          aria-required={ariaRequired}
          aria-describedby={message && id ? `${id}-message` : undefined}
        />
      </Container>
      {message && (
        <Typography
          id={id ? `${id}-message` : undefined}
          as="small"
          size="sm"
          className={cn('ml-1', FIELD_MESSAGE_CLASSES[messageType])}
        >
          {message}
        </Typography>
      )}
    </>
  );
}
