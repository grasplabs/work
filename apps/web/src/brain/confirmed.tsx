import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import type { ComponentProps } from "react";

/** A button for something that can't be undone, asked first. */
export const Confirmed = ({
  label,
  title,
  description,
  confirm,
  busy,
  onConfirm,
  ...button
}: {
  label: string;
  title: string;
  description: string;
  confirm: string;
  busy: boolean;
  onConfirm: () => void;
} & Pick<ComponentProps<typeof Button>, "style" | "variant">) => (
  <AlertDialog>
    <AlertDialogTrigger asChild>
      <Button disabled={busy} size="sm" {...button}>
        {label}
      </Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel />
        <AlertDialogAction onClick={onConfirm} variant="destructive">
          {confirm}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);
