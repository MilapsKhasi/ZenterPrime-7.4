import React, { useState } from 'react';
import { useLicense } from '../context/LicenseContext';
import { EditionSelectionModal } from './EditionSelectionModal';
import type { PaidPlanId } from '../lib/licensing';

export const TrialPlanGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { requiresTrialPlanSelection, daysRemaining, selectTrialPlan } = useLicense();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSelectPlan = async (plan: PaidPlanId) => {
    setSaving(true);
    setError(null);
    try {
      const res = await selectTrialPlan(plan);
      if (!res.success) {
        setError(res.error || 'Could not save your selected plan. Please try again.');
      }
    } catch (err: any) {
      setError(err?.message || 'Could not save your selected plan. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {children}
      <EditionSelectionModal
        isOpen={requiresTrialPlanSelection}
        mandatory
        loading={saving}
        daysRemaining={daysRemaining}
        error={error}
        onSelect={handleSelectPlan}
      />
    </>
  );
};

export default TrialPlanGate;
