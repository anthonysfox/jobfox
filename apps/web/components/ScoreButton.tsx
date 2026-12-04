"use client";

import { useActionState } from "react";
import { scoreOneJob, type ScoreState } from "@/app/actions";

export function ScoreButton({ jobId }: { jobId: string }) {
  const [state, action, pending] = useActionState<ScoreState, FormData>(
    scoreOneJob.bind(null, jobId),
    {},
  );
  return (
    <form action={action} className="space-y-2">
      <button
        type="submit"
        disabled={pending}
        className="rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium hover:bg-stone-100 disabled:opacity-60 dark:border-stone-700 dark:hover:bg-stone-800"
      >
        {pending ? "Scoring…" : "Score now"}
      </button>
      {state.error && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {state.error}
        </p>
      )}
    </form>
  );
}
