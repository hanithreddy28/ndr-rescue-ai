"""Create an isolated sandbox tenant. Never commit the returned secret."""
import argparse
import httpx

def main():
    p=argparse.ArgumentParser();p.add_argument("--name",default="ndr-rescue-pilot");args=p.parse_args()
    try:
        response=httpx.post("https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants",json={"name":args.name},timeout=30)
        response.raise_for_status()
    except (httpx.RequestError,httpx.HTTPStatusError) as exc:
        raise SystemExit("Sandbox tenant creation unavailable. Check the docs and try later.") from None
    result=response.json()
    key=result.get("api_key") or result.get("key") or result.get("token")
    if key:
        print("Private sandbox API key (keep secret):",key)
    else:
        print("Tenant response:",result)
if __name__=="__main__":main()
