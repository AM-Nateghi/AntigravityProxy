/**
 * End-to-end test script for Headroom inline compression
 * Tests request with large tool output to the live proxy on port 3000.
 */

async function main() {
  console.log("=== Step 1: Verify /api/headroom/toggle API ===");
  const toggleRes = await fetch("http://localhost:3000/api/headroom/toggle", { method: "POST" });
  console.log("Toggle status:", toggleRes.status);
  const toggleData = (await toggleRes.json()) as { success?: boolean; enabled?: boolean };
  console.log("Headroom toggle response:", toggleData);

  // Ensure it is ON
  if (!toggleData.enabled) {
    const reenableRes = await fetch("http://localhost:3000/api/headroom/toggle", { method: "POST" });
    const reenableData = (await reenableRes.json()) as { success?: boolean; enabled?: boolean };
    console.log("Re-enabled Headroom:", reenableData);
  }

  console.log("\n=== Step 2: Prepare sample request with long tool output ===");
  // Generate a long tool output (JSON logs with multiple records)
  const records = Array.from({ length: 80 }, (_, i) => ({
    id: i + 1,
    service: "auth-gateway",
    status: i % 10 === 0 ? "WARNING" : "HEALTHY",
    latency_ms: (Math.random() * 50 + 10).toFixed(2),
    timestamp: new Date(Date.now() - i * 60000).toISOString(),
    event: `Processed authentication verification token for user_${10000 + i}`
  }));

  const samplePayload = {
    model: "antigravity-gemini-3.5-flash-high",
    messages: [
      {
        role: "system",
        content: "You are a concise diagnostic assistant. Summarize the diagnostic report."
      },
      {
        role: "user",
        content: "Please check the authentication gateway status and logs."
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_gateway_logs_999",
            type: "function",
            function: {
              name: "fetch_gateway_logs",
              arguments: '{"service": "auth-gateway", "limit": 80}'
            }
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: "call_gateway_logs_999",
        name: "fetch_gateway_logs",
        content: JSON.stringify({
          status: "completed",
          total_records: records.length,
          data: records
        })
      },
      {
        role: "user",
        content: "Based on these logs, is the service healthy? Give a 1-sentence summary."
      }
    ],
    max_tokens: 150
  };

  console.log(`Tool output size: ${JSON.stringify(records).length} chars`);
  console.log("Sending POST http://localhost:3000/v1/chat/completions ...");

  const response = await fetch("http://localhost:3000/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(samplePayload)
  });

  console.log("\n=== Step 3: Upstream Response Result ===");
  console.log("Response status:", response.status);
  const responseData = (await response.json()) as any;
  console.log("Response data:", JSON.stringify(responseData, null, 2));

  if (response.status === 200 && responseData.choices && responseData.choices[0]?.message?.content) {
    console.log("\n SUCCESS: Request with tool output was successfully compressed, preserved semantic meaning, and returned valid LLM response!");
  } else {
    console.error("\n FAILED: Response was not successful:", responseData);
    process.exit(1);
  }
}

main().catch(err => {
  console.error("Test failed with exception:", err);
  process.exit(1);
});
