import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// Radix Select reserves the empty value for clearing a selection.
const ALL = "__all__";

export function WorkspaceFilterSelect({ value, onChange, workspaces }: {
  value: string;
  onChange: (workspace: string) => void;
  workspaces: readonly string[];
}) {
  return (
    <Select value={value || ALL} onValueChange={next => onChange(next === ALL ? "" : next)}>
      <SelectTrigger aria-label="Workspace" className="w-44 max-w-[44%] shrink-0 max-md:gap-1 max-md:px-2">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        <SelectItem value={ALL}>All workspaces</SelectItem>
        {workspaces.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
