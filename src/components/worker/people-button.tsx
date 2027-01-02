import { PersonIcon, PlusIcon } from "./task-icons";

/**
 * Who works on the task, at the far end of the new task's heading (user request 2027-01-02): a person with a plus under it, which adds
 * someone. With people added their number takes the place of the plus. Once the task runs its time stands there instead.
 */
export function PeopleButton({ label, count, disabled, onPress }: Readonly<{ /** What pressing does, or who was added. */ label: string; /** Already added. */ count: string | null; disabled?: boolean; onPress: () => void }>) {
  return (
    <button type="button" className={`task-people-button${count ? " has-people" : ""}`} onClick={onPress} disabled={disabled} aria-label={label} title={label}>
      <PersonIcon size={30} />
      <span aria-hidden="true">{count ?? <PlusIcon size={16} />}</span>
    </button>
  );
}
