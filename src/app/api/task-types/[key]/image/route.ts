import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { parseTaskType, TASK_TYPE_IMAGE_MAX_BYTES, type TaskTypeImageError } from "@/features/excellence/model";
import { reportExcellenceError } from "@/features/excellence/server";
import { setTaskTypeImage } from "@/features/excellence/task-type-images";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };
const STATUS: Readonly<Record<TaskTypeImageError, number>> = { invalidImage: 400, imageTooLarge: 413, notFound: 404, forbidden: 403, failed: 503 };
const refuse = (error: TaskTypeImageError) => NextResponse.json({ error }, { status: STATUS[error], headers: noStore });

type Context = { params: Promise<{ key: string }> };

async function change(request: Request, { params }: Context, readImage: () => Promise<Uint8Array | TaskTypeImageError | null>) {
  if (!isSameOriginRequest(request)) return refuse("forbidden");
  const auth = await authorizeRequest("evaluations:manage");
  if (!auth.ok) return auth.response;
  const taskType = parseTaskType((await params).key);
  if (!taskType) return refuse("notFound");
  const image = await readImage();
  if (typeof image === "string") return refuse(image);
  try {
    const result = await setTaskTypeImage(auth.user.id, taskType, image);
    if (!result.ok) return refuse(result.error);
    revalidatePath("/[locale]/account/settings", "page");
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (error) {
    reportExcellenceError("typeImage", error);
    return refuse("failed");
  }
}

/** Multipart: sets the task type's image (`image`, a JPEG compressed on the device). */
export async function POST(request: Request, context: Context) {
  return change(request, context, async () => {
    if (Number(request.headers.get("content-length") ?? "0") > TASK_TYPE_IMAGE_MAX_BYTES + 64 * 1024) return "imageTooLarge";
    const image = await request.formData().then((form) => form.get("image")).catch(() => null);
    if (!(image instanceof File)) return "invalidImage";
    if (image.size > TASK_TYPE_IMAGE_MAX_BYTES) return "imageTooLarge";
    return new Uint8Array(await image.arrayBuffer());
  });
}

/** Removes the task type's image; its built-in icon shows again. */
export async function DELETE(request: Request, context: Context) {
  return change(request, context, async () => null);
}
