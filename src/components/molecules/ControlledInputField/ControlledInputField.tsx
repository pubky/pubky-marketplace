'use client';

import { useLocale } from 'next-intl';
import { Controller, FieldValues } from 'react-hook-form';
import { Container } from '@/atoms/Container/Container';
import { Label } from '@/atoms/Label/Label';
import { FORM_LABEL_CLASSES, FORM_REQUIRED_LABEL_CLASSES } from '@/config/forms';
import { decimalMark, displayDecimal, readDecimal } from '@/i18n/decimal-input';
import { cn } from '@/libs/utils/utils';
import { InputField } from '../InputField/InputField';
import type { ControlledInputFieldProps } from './ControlledInputField.types';

export function ControlledInputField<T extends FieldValues>({
  name,
  control,
  label,
  labelHint,
  markRequired = false,
  placeholder,
  decimal = false,
  maxLength,
  variant = 'dashed',
  size = 'lg',
  icon,
  iconPosition,
  disabled = false,
  loading = false,
  loadingText,
  onPaste,
  className,
  inputClassName,
  type,
  autoComplete,
  dataCy,
}: ControlledInputFieldProps<T>) {
  const locale = useLocale();
  const separator = decimal ? decimalMark(locale) : '.';
  const field = (
    <Controller
      name={name}
      control={control}
      render={({ field: controllerField, fieldState }) => (
        <InputField
          id={name}
          name={controllerField.name}
          value={decimal ? displayDecimal(controllerField.value ?? '', separator) : controllerField.value}
          onChange={
            decimal
              ? (event) => controllerField.onChange(readDecimal(event.target.value, separator))
              : controllerField.onChange
          }
          onBlur={controllerField.onBlur}
          maxLength={maxLength}
          placeholder={decimal && placeholder ? displayDecimal(placeholder, separator) : placeholder}
          variant={variant}
          size={size}
          icon={icon}
          iconPosition={iconPosition}
          disabled={disabled}
          loading={loading}
          loadingText={loadingText}
          onPaste={onPaste}
          className={className ?? 'mb-0'}
          inputClassName={inputClassName}
          type={type}
          inputMode={decimal ? 'decimal' : undefined}
          autoComplete={autoComplete}
          dataCy={dataCy}
          aria-required={markRequired || undefined}
          status={fieldState.error ? 'error' : 'default'}
          message={fieldState.error?.message}
          messageType={fieldState.error ? 'error' : 'default'}
        />
      )}
    />
  );

  if (!label) {
    return field;
  }

  return (
    <Container className="gap-2">
      <Label
        htmlFor={name}
        className={cn(FORM_LABEL_CLASSES, markRequired && FORM_REQUIRED_LABEL_CLASSES)}
        data-required={markRequired || undefined}
      >
        {label}
        {labelHint}
      </Label>
      {field}
    </Container>
  );
}
