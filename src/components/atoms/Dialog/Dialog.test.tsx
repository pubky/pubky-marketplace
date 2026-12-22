import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UseDialogKeyboardOrchestratorResult } from '@/hooks/useDialogKeyboardOrchestrator/useDialogKeyboardOrchestrator.types';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './Dialog';

const mockUseDialogKeyboardOrchestrator = vi.hoisted(() =>
  vi.fn<() => UseDialogKeyboardOrchestratorResult>(() => ({
    spacerHeight: 0,
    contentStyle: undefined,
    layerStyle: undefined,
  })),
);

vi.mock('@/hooks/useDialogKeyboardOrchestrator/useDialogKeyboardOrchestrator', () => ({
  useDialogKeyboardOrchestrator: mockUseDialogKeyboardOrchestrator,
}));

beforeEach(() => {
  mockUseDialogKeyboardOrchestrator.mockReturnValue({
    spacerHeight: 0,
    contentStyle: undefined,
    layerStyle: undefined,
  });
});

describe('Dialog', () => {
  it('renders with default props', () => {
    render(<Dialog>Default Dialog</Dialog>);
    const dialog = screen.getByText('Default Dialog');
    expect(dialog).toBeInTheDocument();
  });

  it('closes dialog when overlay is clicked', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    render(
      <Dialog open={true} onOpenChange={onOpenChange}>
        <DialogContent>
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).toBeInTheDocument();

    await user.click(overlay as Element);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('renders close button with hidden class when showCloseButton is false', () => {
    render(
      <Dialog open={true}>
        <DialogContent showCloseButton={false}>
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const closeButton = document.querySelector('[data-slot="dialog-close"]');
    expect(closeButton).toBeInTheDocument();
    expect(closeButton).toHaveClass('hidden');
  });

  it('does not apply keyboard orchestrator styles by default', () => {
    mockUseDialogKeyboardOrchestrator.mockReturnValue({
      spacerHeight: 120,
      contentStyle: { scrollPaddingBottom: '144px' },
      layerStyle: { top: '40px', bottom: 'auto', height: '420px' },
    });

    render(
      <Dialog open={true}>
        <DialogContent>
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const dialogContent = screen.getByTestId('dialog-content');
    expect(dialogContent).not.toHaveClass('will-change-transform');
    expect(dialogContent).not.toHaveStyle({ scrollPaddingBottom: '144px' });
    expect(document.querySelector('[data-slot="dialog-keyboard-spacer"]')).not.toBeInTheDocument();
    expect(dialogContent.parentElement).not.toHaveStyle({ height: '420px' });
  });

  it('applies keyboard spacer and scroll padding when keyboard is visible', () => {
    mockUseDialogKeyboardOrchestrator.mockReturnValue({
      spacerHeight: 120,
      contentStyle: { scrollPaddingBottom: '144px' },
      layerStyle: { top: '40px', bottom: 'auto', height: '420px' },
    });

    render(
      <Dialog open={true}>
        <DialogContent avoidKeyboard>
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const dialogContent = screen.getByTestId('dialog-content');
    expect(dialogContent).not.toHaveClass('will-change-transform');
    expect(dialogContent).not.toHaveStyle({ transform: 'translateY(-120px)' });
    expect(dialogContent).toHaveStyle({ scrollPaddingBottom: '144px' });

    const spacer = document.querySelector('[data-slot="dialog-keyboard-spacer"]');
    expect(spacer).toBeInTheDocument();
    expect(spacer).toHaveAttribute('aria-hidden', 'true');
    expect(spacer).toHaveStyle({ height: '120px' });
  });

  it('fits the dialog layer to the visible area above the keyboard', () => {
    mockUseDialogKeyboardOrchestrator.mockReturnValue({
      spacerHeight: 0,
      contentStyle: { maxHeight: '372px' },
      layerStyle: { top: '40px', bottom: 'auto', height: '420px' },
    });

    render(
      <Dialog open={true}>
        <DialogContent avoidKeyboard centered>
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const dialogContent = screen.getByTestId('dialog-content');
    expect(dialogContent).toHaveStyle({ maxHeight: '372px' });
    expect(dialogContent.parentElement).toHaveStyle({ top: '40px', height: '420px' });
  });

  it('uses the mobile bottom-drawer treatment by default', () => {
    render(
      <Dialog open={true}>
        <DialogContent>
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const dialogContent = screen.getByTestId('dialog-content');
    expect(dialogContent.parentElement).toHaveClass('items-end', 'sm:items-center');
    expect(dialogContent).toHaveClass('data-[state=open]:slide-in-from-bottom', 'rounded-t-lg', 'm-0', 'sm:m-4');
  });

  it('centers on every breakpoint with a mobile gutter when centered', () => {
    render(
      <Dialog open={true}>
        <DialogContent centered>
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const dialogContent = screen.getByTestId('dialog-content');
    expect(dialogContent.parentElement).toHaveClass('items-center');
    expect(dialogContent.parentElement).not.toHaveClass('items-end');
    // No drawer slide — fade + zoom at all widths, fully rounded, with its own margin.
    expect(dialogContent).not.toHaveClass('data-[state=open]:slide-in-from-bottom');
    expect(dialogContent).toHaveClass('data-[state=open]:zoom-in-95', 'data-[state=open]:fade-in-0');
    expect(dialogContent).toHaveClass('rounded-xl', 'm-6', 'sm:m-4');
    expect(dialogContent).not.toHaveClass('rounded-t-lg');
  });

  it('keeps centered layout classes when overrideDefaults drops the default styling', () => {
    render(
      <Dialog open={true}>
        <DialogContent centered overrideDefaults>
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const dialogContent = screen.getByTestId('dialog-content');
    expect(dialogContent.parentElement).toHaveClass('items-center');
    expect(dialogContent).toHaveClass('m-6', 'sm:m-4', 'data-[state=open]:zoom-in-95');
    expect(dialogContent).not.toHaveClass('rounded-xl', 'bg-background');
  });

  it('renders an sr-only title when hiddenTitle is provided without DialogTitle', () => {
    render(
      <Dialog open={true}>
        <DialogContent hiddenTitle="Hidden Accessible Title">
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Hidden Accessible Title' });
    expect(dialog).toBeInTheDocument();
    const headings = screen.getAllByRole('heading');
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveClass('sr-only');
  });

  it('suppresses hiddenTitle when a nested DialogTitle is mounted to avoid duplicate ids', () => {
    function NestedHeader() {
      return (
        <DialogHeader>
          <DialogTitle>Visible Title</DialogTitle>
        </DialogHeader>
      );
    }

    render(
      <Dialog open={true}>
        <DialogContent hiddenTitle="Hidden Fallback Title">
          <NestedHeader />
          <div>Dialog Content</div>
        </DialogContent>
      </Dialog>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Visible Title' });
    expect(dialog).toBeInTheDocument();
    const headings = screen.getAllByRole('heading');
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Visible Title');

    const ids = Array.from(document.querySelectorAll('[id]')).map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
