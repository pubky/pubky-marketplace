import { fireEvent, render, screen } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';
import { ControlledInputField } from './ControlledInputField';

interface TestFormData {
  testField: string;
}

function TestWrapper({ children }: { children: (form: ReturnType<typeof useForm<TestFormData>>) => React.ReactNode }) {
  const form = useForm<TestFormData>({
    defaultValues: { testField: '' },
  });
  return <>{children(form)}</>;
}

describe('ControlledInputField', () => {
  it('keeps the full text keyboard available for localized decimal amounts', () => {
    render(
      <TestWrapper>
        {(form) => <ControlledInputField name="testField" label="Amount" control={form.control} decimal />}
      </TestWrapper>,
    );
    const input = screen.getByRole('textbox', { name: 'Amount' });
    expect(input).toHaveAttribute('type', 'text');
    expect(input).not.toHaveAttribute('inputmode');
  });

  it('renders with label', () => {
    render(
      <TestWrapper>
        {(form) => (
          <ControlledInputField<TestFormData>
            name="testField"
            control={form.control}
            label="Test Label"
            placeholder="Enter value"
          />
        )}
      </TestWrapper>,
    );

    expect(screen.getByText('Test Label')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Enter value')).toBeInTheDocument();
  });

  it('renders with label hint', () => {
    render(
      <TestWrapper>
        {(form) => (
          <ControlledInputField<TestFormData>
            name="testField"
            control={form.control}
            label="Test Label"
            labelHint={<span data-testid="hint">Hint text</span>}
          />
        )}
      </TestWrapper>,
    );

    expect(screen.getByTestId('hint')).toBeInTheDocument();
  });

  it('forwards paste events to the input', () => {
    const handlePaste = vi.fn();

    render(
      <TestWrapper>
        {(form) => (
          <ControlledInputField<TestFormData>
            name="testField"
            control={form.control}
            label="Test Label"
            placeholder="Enter value"
            onPaste={handlePaste}
          />
        )}
      </TestWrapper>,
    );

    fireEvent.paste(screen.getByPlaceholderText('Enter value'), {
      clipboardData: {
        getData: () => 'pasted value',
      },
    });

    expect(handlePaste).toHaveBeenCalled();
  });

  it('renders without a label wrapper', () => {
    render(
      <TestWrapper>
        {(form) => (
          <ControlledInputField<TestFormData> name="testField" control={form.control} placeholder="Enter value" />
        )}
      </TestWrapper>,
    );

    expect(screen.queryByText('Test Label')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Enter value')).toBeInTheDocument();
  });

  it('forwards spellCheck to the input', () => {
    render(
      <TestWrapper>
        {(form) => (
          <ControlledInputField<TestFormData>
            name="testField"
            control={form.control}
            placeholder="Enter value"
            spellCheck={false}
          />
        )}
      </TestWrapper>,
    );

    expect(screen.getByPlaceholderText('Enter value')).toHaveAttribute('spellcheck', 'false');
  });
});
