# FastMCP: pip install fastmcp
import asyncio
import os

from fastmcp import Client


async def main():
    async with Client(os.environ["HANGUP_URL"]) as client:
        result = await client.call_tool("echo", {"text": "hello"})
        print(result.content)


asyncio.run(main())
