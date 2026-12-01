import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, executable_path='/usr/bin/chromium', args=['--no-sandbox','--disable-dev-shm-usage'])
        ctx = await browser.new_context(viewport={'width':960,'height':540})
        page = await ctx.new_page()
        await page.set_content('''<!doctype html><html><body style="margin:0">
        <iframe id="game" style="position:absolute;left:200px;top:100px;width:500px;height:300px;border:0"></iframe>
        <script>window.received=0; window.addEventListener('message',e=>{if(e.data && e.data.click)window.received++})</script>
        </body></html>''')
        frame = page.frames[1]
        await frame.set_content('<html><body style="margin:0;background:#000"><div id="play" style="position:absolute;left:150px;top:80px;width:150px;height:100px;background:lime">PLAY GAME</div></body></html>')
        await frame.evaluate('document.getElementById("play").addEventListener("click", () => parent.postMessage({click:1}, "*"))')
        session = await ctx.new_cdp_session(page)
        x,y=200+150+75,100+80+50
        for kind,button,buttons in [('mouseMoved','none',0),('mousePressed','left',1),('mouseReleased','left',0)]:
            await session.send('Input.dispatchMouseEvent',{'type':kind,'x':x,'y':y,'button':button,'buttons':buttons,'clickCount':1 if kind!='mouseMoved' else 0})
            if kind=='mousePressed': await page.wait_for_timeout(65)
        await page.wait_for_timeout(100)
        num=await page.evaluate('window.received')
        print('chromium iframe observed clicks:',num)
        assert num==1
        await browser.close()

asyncio.run(main())
