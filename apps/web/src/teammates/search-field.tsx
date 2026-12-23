import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";

/** The line to look something up on, over the directory and the company. */
export const SearchField = ({
  label,
  placeholder = label,
  sought,
  onSeek,
}: {
  label: string;
  placeholder?: string;
  sought: string;
  onSeek: (sought: string) => void;
}) => (
  <InputGroup>
    <InputGroupAddon>
      <Icon icon={SearchIcon} />
    </InputGroupAddon>
    <InputGroupInput
      aria-label={label}
      onValueChange={onSeek}
      placeholder={placeholder}
      type="search"
      value={sought}
    />
  </InputGroup>
);
