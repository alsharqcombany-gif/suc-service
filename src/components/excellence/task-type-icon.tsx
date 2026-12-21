"use client";

import { useState } from "react";
import type { TaskType } from "@/features/work/model";
import { taskTypeIcon } from "./task-type-icons";

/** A task type's icon: the image the Admin uploaded, or the built-in icon when there is none or it does not load. Decorative. */
export function TaskTypeIcon({ type, imageUrl }: Readonly<{ type: TaskType; imageUrl: string | null }>) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!imageUrl || failedUrl === imageUrl) return taskTypeIcon(type);
  // eslint-disable-next-line @next/next/no-img-element -- signed Storage URL, already icon-sized
  return <img className="task-type-image" src={imageUrl} alt="" onError={() => setFailedUrl(imageUrl)} />;
}
