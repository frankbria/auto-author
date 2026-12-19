'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { HugeiconsIcon } from '@hugeicons/react';
import { Loading03Icon, Download01Icon, CancelCircleIcon, CheckmarkCircle02Icon, SquareLock02Icon } from '@hugeicons/core-free-icons';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { ExportStatus } from '@/types/export';

interface ExportProgressModalProps {
  /** Whether the modal is open */
  isOpen: boolean;
  /** Current export status */
  status: ExportStatus;
  /** Progress percentage (0-100) */
  progress?: number;
  /** Estimated time remaining in seconds */
  estimatedTime?: number;
  /** Error message if export failed */
  error?: string;
  /** Callback when user cancels export */
  onCancel?: () => void;
  /** Callback when user closes the modal after completion/error */
  onClose: () => void;
  /** Filename of the exported file */
  filename?: string;
  /** The export was refused because the plan doesn't include it (402): offer the upgrade, not a retry */
  upgradeRequired?: boolean;
}

/**
 * Modal showing export progress with status updates
 *
 * Displays different states:
 * - Pending: Preparing export
 * - Processing: Shows progress bar and estimated time
 * - Completed: Success message with filename
 * - Failed: Error message with option to retry
 *
 * @example
 * ```tsx
 * <ExportProgressModal
 *   isOpen={isExporting}
 *   status={exportStatus}
 *   progress={exportProgress}
 *   estimatedTime={30}
 *   onCancel={handleCancelExport}
 *   onClose={handleCloseProgress}
 * />
 * ```
 */
export function ExportProgressModal({
  isOpen,
  status,
  progress = 0,
  estimatedTime,
  error,
  onCancel,
  onClose,
  filename,
  upgradeRequired = false,
}: ExportProgressModalProps) {
  const [elapsedTime, setElapsedTime] = useState(0);

  // Track elapsed time while processing. The reset lives in cleanup rather than
  // at the top of the effect (#584): `elapsedTime` is only read while the status
  // is processing or pending, so clearing it on the way out is invisible, and it
  // costs one render pass fewer than a synchronous setState in the effect body.
  useEffect(() => {
    if (status !== 'processing' && status !== 'pending') return;

    const interval = setInterval(() => {
      setElapsedTime((prev) => prev + 1);
    }, 1000);

    return () => {
      clearInterval(interval);
      setElapsedTime(0);
    };
  }, [status]);

  const formatTime = (seconds: number) => {
    if (seconds < 60) {
      return `${seconds}s`;
    }
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}m ${secs}s`;
  };

  const getStatusIcon = () => {
    switch (status) {
      case 'completed':
        return <HugeiconsIcon icon={CheckmarkCircle02Icon} size={48} className="text-green-500" />;
      case 'failed':
        // A plan refusal: nothing went wrong, so nothing red (#1409).
        if (upgradeRequired) return <HugeiconsIcon icon={SquareLock02Icon} size={48} className="text-primary" />;
        return <HugeiconsIcon icon={CancelCircleIcon} size={48} className="text-red-500" />;
      case 'processing':
      case 'pending':
      default:
        return <HugeiconsIcon icon={Loading03Icon} size={48} className="text-primary animate-spin" />;
    }
  };

  const getStatusTitle = () => {
    switch (status) {
      case 'pending':
        return 'Preparing Export...';
      case 'processing':
        return 'Generating Export...';
      case 'completed':
        return 'Export Complete!';
      case 'failed':
        return upgradeRequired ? 'Upgrade to export your book' : 'Export Failed';
      default:
        return 'Exporting...';
    }
  };

  const getStatusDescription = () => {
    switch (status) {
      case 'pending':
        return 'Preparing your book for export';
      case 'processing':
        return 'Converting your content to the selected format';
      case 'completed':
        return filename
          ? `Your book has been exported successfully as ${filename}`
          : 'Your book has been exported successfully';
      case 'failed':
        return error || 'An error occurred while exporting your book. Please try again.';
      default:
        return 'Processing...';
    }
  };

  const canCancel = status === 'pending' || status === 'processing';
  const isComplete = status === 'completed' || status === 'failed';

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="sm:max-w-[450px] bg-background border-input"
        onPointerDownOutside={(e) => canCancel ? undefined : e.preventDefault()}
        onEscapeKeyDown={(e) => canCancel ? undefined : e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            {getStatusIcon()}
            <span>{getStatusTitle()}</span>
          </DialogTitle>
          <DialogDescription>
            {getStatusDescription()}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          {/* Progress Bar for Processing State */}
          {(status === 'processing' || status === 'pending') && (
            <div className="space-y-2">
              <Progress value={progress} className="h-2" />
              <div className="flex justify-between text-sm text-muted-foreground">
                <span>{progress}% complete</span>
                {estimatedTime !== undefined && (
                  <span>
                    ~{formatTime(estimatedTime)} remaining
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Elapsed Time for Long Operations */}
          {(status === 'processing' || status === 'pending') && elapsedTime > 10 && (
            <div className="text-sm text-muted-foreground text-center">
              {elapsedTime > 20 ? (
                <>This is taking longer than expected. Large books may take up to a minute.</>
              ) : (
                <>Elapsed time: {formatTime(elapsedTime)}</>
              )}
            </div>
          )}

          {/* Success Actions */}
          {status === 'completed' && (
            <div className="flex justify-center pt-2">
              <Button onClick={onClose} className="min-w-[120px]">
                <HugeiconsIcon icon={Download01Icon} size={16} className="mr-2" />
                Done
              </Button>
            </div>
          )}

          {/* Error Actions */}
          {status === 'failed' && (
            <div className="flex justify-center gap-2 pt-2">
              <Button variant="outline" onClick={onClose}>
                Close
              </Button>
              {upgradeRequired ? (
                <Button asChild>
                  <Link href="/dashboard/settings?tab=billing">Upgrade to Pro</Link>
                </Button>
              ) : (
                onCancel && (
                  <Button onClick={onCancel}>
                    Retry Export
                  </Button>
                )
              )}
            </div>
          )}

          {/* Cancel Button for In-Progress */}
          {canCancel && onCancel && (
            <div className="flex justify-center pt-2">
              <Button variant="outline" onClick={onCancel}>
                Cancel Export
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
