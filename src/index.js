import { bot, ledger } from "./app.js";
import { formatReceipt, mainMenuKeyboard } from "./format.js";
import { createIpnServer, loadNowPaymentsConfig } from "./nowpayments.js";

let ipnServer = null;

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
  const ipnConfig = loadNowPaymentsConfig();
  if (ipnConfig.apiKey && ipnConfig.ipnSecret) {
    ipnServer = createIpnServer({
      ledger,
      config: ipnConfig,
      onOrderPaid: async (result) => {
        const order = result?.order;
        if (!order) return;
        const chatId = order.chatId ?? order.userId;
        if (!chatId) return;
        const now = Date.now();
        await bot.api.sendMessage(
          chatId,
          formatReceipt({
            order,
            package: result.package,
            status: ledger.getUserStatus(order.userId, now),
            now,
          }),
          { parse_mode: "HTML", reply_markup: mainMenuKeyboard() },
        );
      },
    });
    ipnServer.on("error", (error) => {
      console.error("NOWPayments IPN server error:", error?.message ?? String(error));
    });
    ipnServer.listen(ipnConfig.ipnPort, () => {
      console.log(`NOWPayments IPN listening on ${ipnConfig.ipnPath} (port ${ipnConfig.ipnPort})`);
    });
  } else {
    console.log("NOWPayments IPN listener not started (set NOWPAYMENTS_API_KEY and NOWPAYMENTS_IPN_SECRET)");
  }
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
    if (ipnServer) {
      try {
        ipnServer.close();
      } catch {
        /* ignore */
      }
    }
    process.exit(0);
  });
}
