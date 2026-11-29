const emit = (level: string, message: string, error?: unknown) => {
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${message}`;
  const out = level === "INFO" ? console.log : console.error;
  if (error === undefined) out(line);
  else out(line, error);
};

export const log = {
  info: (message: string) => emit("INFO", message),
  warn: (message: string, error?: unknown) => emit("WARN", message, error),
  error: (message: string, error?: unknown) => emit("ERROR", message, error),
};
