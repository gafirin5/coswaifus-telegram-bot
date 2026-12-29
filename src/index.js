import { bot } from "./app.js";

try {
  const me = await bot.api.getMe();
  await bot.api.setMyCommands([
    { command: "start", description: "Open the main menu" },
    { command: "search", description: "Search works by keyword" },
    { command: "random", description: "Open a random work" },
    { command: "trending", description: "Hot right now" },
    { command: "latest", description: "Newest works" },
    { command: "popular", description: "Most viewed works" },
    { command: "collections", description: "Browse collections" },
    { command: "tags", description: "Browse popular tags" },
    { command: "creators", description: "Browse creators" },
    { command: "premium", description: "Premium packages and status" },
    { command: "status", description: "Your badge and Premium time" },
    { command: "terms", description: "Payment terms" },
    { command: "paysupport", description: "Payment and refund support" },
    { command: "help", description: "Show commands" },
  ]);
  console.log(`Coswaifus Telegram bot @${me.username} listening`);
  await bot.start({ allowedUpdates: ["message", "callback_query", "pre_checkout_query"] });
} catch (error) {
  console.error("failed to start:", error?.description ?? error?.message ?? String(error));
  process.exit(1);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    console.log(`${signal} received, stopping`);
    bot.stop();
    process.exit(0);
  });
}
