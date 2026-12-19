/**
 * AI Service Error Handler
 * Provides comprehensive error handling for AI service operations
 */

import { showErrorNotification } from '@/components/errors/ErrorNotification';
import { ErrorType, ErrorSeverity, requestIdOf } from '@/lib/errors';

/**
 * AI Service error response structure
 */
export interface AIErrorResponse {
  message: string;
  status_code: number;
  estimated_retry_after?: number; // seconds
  /** "day", "month" or "trial" when the 429 is an exhausted AI allowance (X-AI-Quota-Period). */
  quota_period?: string;
  /** False when the backend says trying again cannot help (#1407). */
  retryable?: boolean;
  error_type?: 'rate_limit' | 'network' | 'service_unavailable' | 'validation' | 'entitlement' | 'unknown';
}

/**
 * AI Service result
 */
export interface AIServiceResult<T> {
  data?: T;
  error?: string;
  retryAfter?: number;
  canRetry?: boolean;
}

/** The backend's text for a 402 that has nothing more specific to say. */
const GENERIC_ENTITLEMENT_MESSAGE = 'Your plan does not include this feature.';

/**
 * True for the backend's per-plan quota 429 (#766), as opposed to the transient
 * per-endpoint rate limit: its detail already states the cap and when it resets,
 * and waiting a few minutes cannot help.
 */
export function isQuotaCapMessage(message: string | undefined): boolean {
  return /^AI usage limit reached/.test(message ?? '');
}

/**
 * True for an outage only we can fix (no credit with the provider, a rejected
 * key): the backend answers 503 and says trying again cannot help (#1407).
 */
export function isAiOutage(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { statusCode, retryable } = error as Error & { statusCode?: number; retryable?: boolean };
  return statusCode === 503 && retryable === false;
}

/** True when the allowance that ran out is the free trial's, which never resets. */
function isTrialUsedUp({ quota_period, message }: Partial<AIErrorResponse>): boolean {
  return quota_period ? quota_period === 'trial' : /^AI usage limit reached \(.*in the free trial\)/.test(message ?? '');
}

/**
 * Extract error details from various error types
 */
function extractErrorDetails(error: unknown): Partial<AIErrorResponse> {
  // Handle Error objects
  if (error instanceof Error) {
    const message = error.message;
    // Callers (e.g. bookClient.aiError) may attach the HTTP status directly,
    // with the retry time and the allowance period the response carried.
    const attached = error as Error & { statusCode?: number; retryAfter?: number; quotaPeriod?: string; retryable?: boolean };
    const attachedStatus = attached.statusCode;

    // Try to parse JSON from error message
    try {
      const jsonMatch = message.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        const statusCode = parsed.status_code || attachedStatus || extractStatusCode(message);
        return {
          message: parsed.message || parsed.error || parsed.detail || message,
          status_code: statusCode,
          estimated_retry_after: parsed.estimated_retry_after ?? attached.retryAfter,
          quota_period: attached.quotaPeriod,
          // Backend structured errors don't send error_type; derive it from the
          // status code so a 402 is classified as an entitlement denial (#174).
          error_type: parsed.error_type || determineErrorType(statusCode, message),
        };
      }
    } catch {
      // Not JSON, continue with plain error message
    }

    // Prefer an attached status; else extract from the message text.
    const statusCode = attachedStatus || extractStatusCode(message);

    return {
      message,
      status_code: statusCode,
      estimated_retry_after: attached.retryAfter,
      quota_period: attached.quotaPeriod,
      retryable: attached.retryable,
      error_type: determineErrorType(statusCode, message),
    };
  }

  // Handle plain objects
  if (typeof error === 'object' && error !== null) {
    const err = error as Record<string, unknown>;
    const statusCode = Number(err.status_code || err.statusCode || 500);
    const message = String(err.message || err.detail || 'An unknown error occurred');
    return {
      message,
      status_code: statusCode,
      estimated_retry_after: Number(err.estimated_retry_after || 0),
      error_type: (err.error_type as AIErrorResponse['error_type']) || determineErrorType(statusCode, message),
    };
  }

  // Fallback for unknown error types
  return {
    message: String(error),
    status_code: 500,
    error_type: 'unknown',
  };
}

/**
 * Extract status code from error message
 */
function extractStatusCode(message: string): number {
  const match = message.match(/\b(4\d{2}|5\d{2})\b/);
  return match ? parseInt(match[1], 10) : 500;
}

/**
 * Determine error type from status code and message
 */
function determineErrorType(statusCode: number, message: string): AIErrorResponse['error_type'] {
  if (statusCode === 402) return 'entitlement';
  if (statusCode === 429) return 'rate_limit';
  if (statusCode === 422 || statusCode === 400) return 'validation';
  if (statusCode === 503 || statusCode === 504) return 'service_unavailable';
  if (message.toLowerCase().includes('network') || message.toLowerCase().includes('fetch')) return 'network';
  return 'unknown';
}

/**
 * A wait as the user should read it: "4 seconds", "1 second", "5 minutes".
 * The provider's limit clears in seconds; a quota-style wait runs to minutes.
 */
function formatWait(seconds: number): string {
  const [amount, unit] = seconds < 60 ? [seconds, 'second'] : [Math.ceil(seconds / 60), 'minute'];
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

/**
 * Get user-friendly error message based on error type
 */
function getUserFriendlyMessage(errorDetails: Partial<AIErrorResponse>): string {
  const { error_type, estimated_retry_after } = errorDetails;

  switch (error_type) {
    case 'rate_limit':
      return estimated_retry_after
        ? `AI service rate limit reached. Please wait ${formatWait(estimated_retry_after)} before retrying.`
        : 'AI service rate limit reached. Please try again in a few minutes.';

    case 'network':
      return 'Network connection issue. Please check your internet connection and try again.';

    case 'service_unavailable':
      return 'AI service is temporarily unavailable. Please try again in a moment.';

    case 'validation':
      // What the backend said is the useful part ("longer than the limit of
      // 32,000 characters"); its bare "Validation error" is not.
      return errorDetails.message && errorDetails.message !== 'Validation error'
        ? errorDetails.message
        : 'Invalid request data. Please check your input and try again.';

    case 'entitlement':
      // The free trial's refusals say what the trial includes and what Pro adds;
      // the bare generic denial says nothing the fallback doesn't.
      return errorDetails.message && errorDetails.message !== GENERIC_ENTITLEMENT_MESSAGE
        ? errorDetails.message
        : 'Your current plan does not include this feature. Upgrade your plan to continue.';

    default:
      return errorDetails.message || 'An error occurred while processing your request.';
  }
}

/**
 * Determine if error is retryable
 */
function isRetryable(errorDetails: Partial<AIErrorResponse>): boolean {
  const { error_type, status_code } = errorDetails;

  // Retryable error types
  if (error_type === 'rate_limit') return true;
  if (error_type === 'network') return true;
  if (error_type === 'service_unavailable') return true;

  // Retryable status codes
  if (status_code === 429) return true;
  if (status_code === 503) return true;
  if (status_code === 504) return true;

  return false;
}

/**
 * Handle AI service errors
 *
 * @param error - The error object from the AI service
 * @param onRetry - Optional callback for retry action
 * @returns AI service result
 */
export async function handleAIServiceError<T>(
  error: unknown,
  onRetry?: () => void | Promise<void>
): Promise<AIServiceResult<T>> {
  const errorDetails = extractErrorDetails(error);
  const userMessage = getUserFriendlyMessage(errorDetails);
  const retryable = isRetryable(errorDetails);

  // Entitlement denial (issue #174): a paywall, not a transient failure. Show an
  // upgrade path — never a retry.
  if (errorDetails.error_type === 'entitlement') {
    showErrorNotification(
      {
        type: ErrorType.ENTITLEMENT,
        severity: ErrorSeverity.HIGH,
        message: 'Upgrade required',
        details: userMessage,
        statusCode: errorDetails.status_code,
        retryable: false,
        correlationId: requestIdOf(error) ?? `entitlement-${Date.now()}`,
        timestamp: new Date(),
        suggestedActions: [
          'Upgrade your plan to unlock this feature',
          'Contact support if you believe this is a mistake',
        ],
      },
      { duration: 12000 }
    );

    return { error: userMessage, canRetry: false };
  }

  // Quota cap (#766): the backend detail already states the cap, when it resets and
  // what Pro raises it to. Waiting a few minutes cannot help, so show it verbatim
  // and don't offer a retry.
  // The X-AI-Quota-Period header is the contract (#803); the message prefix is
  // the fallback for a response whose headers could not be read.
  if (
    errorDetails.status_code === 429 &&
    (errorDetails.quota_period || isQuotaCapMessage(errorDetails.message))
  ) {
    const trialUsedUp = isTrialUsedUp(errorDetails);
    const title = trialUsedUp
      ? 'Free trial used up'
      : ({
          day: 'Daily AI limit reached',
          month: 'Monthly AI limit reached',
        }[errorDetails.quota_period ?? ''] ?? 'AI usage limit reached');
    showErrorNotification(
      {
        // Only upgrading gets past a used-up trial, so it carries the link to
        // billing that a plan refusal does. The other allowances come back.
        type: trialUsedUp ? ErrorType.ENTITLEMENT : ErrorType.PERMANENT,
        severity: ErrorSeverity.HIGH,
        message: title,
        details: errorDetails.message,
        statusCode: 429,
        retryable: false,
        correlationId: requestIdOf(error) ?? `ai-quota-${Date.now()}`,
        timestamp: new Date(),
        suggestedActions: [],
      },
      { duration: 12000 }
    );

    return { error: errorDetails.message, canRetry: false };
  }

  // An outage only we can fix (no credit with the provider, a rejected key):
  // "try again in a moment" and a Retry button would be untrue (#1407).
  if (errorDetails.error_type === 'service_unavailable' && errorDetails.retryable === false) {
    const unavailable = 'The AI service is unavailable right now. Please try again later.';
    showErrorNotification(
      {
        type: ErrorType.PERMANENT,
        severity: ErrorSeverity.HIGH,
        message: 'AI Service Unavailable',
        details: unavailable,
        statusCode: errorDetails.status_code,
        retryable: false,
        correlationId: requestIdOf(error) ?? `ai-outage-${Date.now()}`,
        timestamp: new Date(),
        suggestedActions: [],
      },
      { duration: 12000 }
    );

    return { error: unavailable, canRetry: false };
  }

  // Show error notification
  const suggestedActions: string[] = [];

  if (errorDetails.error_type === 'rate_limit') {
    suggestedActions.push('Wait for the rate limit to reset');
    if (errorDetails.estimated_retry_after) {
      suggestedActions.push(`Estimated wait time: ${formatWait(errorDetails.estimated_retry_after)}`);
    }
  } else if (errorDetails.error_type === 'network') {
    suggestedActions.push('Check your internet connection');
    suggestedActions.push('Try again in a moment');
  } else if (errorDetails.error_type === 'service_unavailable') {
    suggestedActions.push('The AI service is experiencing issues');
    suggestedActions.push('Try again in a few minutes');
  } else if (errorDetails.error_type === 'validation') {
    suggestedActions.push('Check your input data');
    suggestedActions.push('Ensure all required fields are filled');
  }

  showErrorNotification(
    {
      type: retryable ? ErrorType.AI_SERVICE : ErrorType.PERMANENT,
      severity: retryable ? ErrorSeverity.MEDIUM : ErrorSeverity.HIGH,
      message: errorDetails.error_type === 'rate_limit' ? 'AI Service Rate Limited' : 'AI Service Error',
      details: userMessage,
      statusCode: errorDetails.status_code,
      retryable,
      correlationId: requestIdOf(error) ?? `ai-error-${Date.now()}`,
      timestamp: new Date(),
      suggestedActions,
    },
    {
      onRetry: retryable ? onRetry : undefined,
      duration: retryable ? 15000 : 10000,
    }
  );

  return {
    error: userMessage,
    retryAfter: errorDetails.estimated_retry_after,
    canRetry: retryable,
  };
}

/**
 * Create a retry handler with countdown support
 */
export function createRetryHandler(
  retryFn: () => void | Promise<void>,
  retryAfter?: number
): () => void {
  return () => {
    if (retryAfter && retryAfter > 0) {
      // Show countdown before retry
      const minutes = Math.ceil(retryAfter / 60);
      const proceed = confirm(
        `The rate limit resets in approximately ${minutes} minute${minutes === 1 ? '' : 's'}. ` +
        `Retrying now may result in another error. Continue anyway?`
      );

      if (!proceed) return;
    }

    void retryFn();
  };
}
