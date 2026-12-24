type Props = {
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
};

/** One-line text, such as a title, that wraps instead of being cut off. */
export function WrappedText({ label, value, placeholder, onChange }: Props) {
  return (
    // A hidden copy of the text sets the height.
    <span
      data-text={value || placeholder}
      className="grid wrap-anywhere after:invisible after:col-start-1 after:row-start-1 after:whitespace-pre-wrap after:content-[attr(data-text)_'_']"
    >
      <textarea
        rows={1}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        className="ed-inline col-start-1 row-start-1 w-full min-w-0 resize-none overflow-hidden wrap-anywhere"
        onChange={(event) => onChange(event.target.value.replace(/[\r\n]+/g, " "))}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
      />
    </span>
  );
}
