import { Transform } from "class-transformer";
import { IsString, Length } from "class-validator";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

// Same bound as the events_cancelled_reason_check constraint (1–300 after trim).
export class CancelEventDto {
  @Transform(trim) @IsString() @Length(1, 300) reason!: string;
}
