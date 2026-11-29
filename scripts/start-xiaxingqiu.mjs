process.env.HOST ||= "127.0.0.1";
process.env.PORT ||= "3000";
process.env.GOLDEARTH_EMBED = "true";

await import("../services/xiaxingqiu/server.js");
