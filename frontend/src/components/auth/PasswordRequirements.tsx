"use client";

import { HugeiconsIcon } from "@hugeicons/react";
import { Tick02Icon, Cancel01Icon, CircleIcon } from "@hugeicons/core-free-icons";

import { isPasswordValid, validatePassword } from "@/lib/password-policy";

// The rule itself is shared with the server (#794); re-exported for existing imports.
export { isPasswordValid, validatePassword };
export type { PasswordValidation } from "@/lib/password-policy";

export interface PasswordRequirementsProps {
  password: string;
  showStrength?: boolean;
  className?: string;
}


/**
 * Calculates password strength as a percentage
 */
export function getPasswordStrength(password: string): {
  percentage: number;
  label: "weak" | "medium" | "strong";
} {
  const validation = validatePassword(password);
  const metCount = [
    validation.minLength,
    validation.hasUppercase,
    validation.hasLowercase,
    validation.hasNumber,
  ].filter(Boolean).length;

  const percentage = (metCount / 4) * 100;

  if (percentage <= 50) {
    return { percentage, label: "weak" };
  } else if (percentage <= 75) {
    return { percentage, label: "medium" };
  }
  return { percentage, label: "strong" };
}

interface RequirementItemProps {
  met: boolean;
  /** Nothing typed yet: the rule is neither met nor broken (#1409). */
  untouched: boolean;
  text: string;
}

function RequirementItem({ met, untouched, text }: RequirementItemProps) {
  return (
    <li className={`flex items-center gap-2 text-sm ${met ? "text-green-700 dark:text-green-400" : "text-muted-foreground"}`}>
      {met ? (
        <HugeiconsIcon icon={Tick02Icon} size={16} aria-hidden="true" />
      ) : untouched ? (
        <HugeiconsIcon icon={CircleIcon} size={16} aria-hidden="true" />
      ) : (
        <HugeiconsIcon icon={Cancel01Icon} size={16} className="text-red-500" aria-hidden="true" />
      )}
      <span>{text}</span>
    </li>
  );
}

/**
 * Password requirements display component with real-time validation feedback
 */
export function PasswordRequirements({
  password,
  showStrength = false,
  className = "",
}: PasswordRequirementsProps) {
  const validation = validatePassword(password);
  const strength = getPasswordStrength(password);

  const strengthColors = {
    weak: "bg-red-500",
    medium: "bg-yellow-500",
    strong: "bg-green-500",
  };

  return (
    <div className={`space-y-2 ${className}`}>
      {showStrength && password.length > 0 && (
        <div className="space-y-1">
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">Password strength</span>
            <span
              className={
                strength.label === "weak"
                  ? "text-destructive"
                  : strength.label === "medium"
                  ? "text-yellow-700 dark:text-yellow-400"
                  : "text-green-700 dark:text-green-400"
              }
            >
              {strength.label.charAt(0).toUpperCase() + strength.label.slice(1)}
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-gray-200 dark:bg-gray-700">
            <div
              className={`h-full rounded-full transition-all duration-300 ${strengthColors[strength.label]}`}
              style={{ width: `${strength.percentage}%` }}
              role="progressbar"
              aria-valuenow={strength.percentage}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Password strength: ${strength.label}`}
            />
          </div>
        </div>
      )}
      <ul className="space-y-1" aria-label="Password requirements">
        <RequirementItem
          untouched={password.length === 0}
          met={validation.minLength}
          text="At least 8 characters"
        />
        <RequirementItem
          untouched={password.length === 0}
          met={validation.hasUppercase}
          text="At least one uppercase letter"
        />
        <RequirementItem
          untouched={password.length === 0}
          met={validation.hasLowercase}
          text="At least one lowercase letter"
        />
        <RequirementItem
          untouched={password.length === 0}
          met={validation.hasNumber}
          text="At least one number"
        />
      </ul>
    </div>
  );
}

export default PasswordRequirements;
