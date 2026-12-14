const defaultLocale = 'en-US';

function requestChatBot(loc) {
    const params = new URLSearchParams(location.search);
    const oReq = new XMLHttpRequest();
    oReq.addEventListener("load", initBotConversation);

    var path = "/chatBot?locale=" + extractLocale(params.get('locale'));

    if (loc) {
        path += "&lat=" + loc.lat + "&long=" + loc.long;
    }

    if (params.has('userId')) {
        path += "&userId=" + params.get('userId');
    }

    if (params.has('userName')) {
        path += "&userName=" + params.get('userName');
    }

    oReq.open("POST", path);
    oReq.send();
}

function extractLocale(localeParam) {
    if (!localeParam) {
        return defaultLocale;
    }
    else if (localeParam === 'autodetect') {
        return navigator.language;
    }
    else {
        return localeParam;
    }
}

function chatRequested() {
    const params = new URLSearchParams(location.search);

    if (params.has('shareLocation')) {
        getUserLocation(requestChatBot);
    }
    else {
        requestChatBot();
    }
}

function getUserLocation(callback) {
    navigator.geolocation.getCurrentPosition(
        function(position) {
            var location = {
                lat: position.coords.latitude,
                long: position.coords.longitude
            };
            callback(location);
        },
        function(error) {
            console.log("location error:" + error.message);
            callback();
        });
}

function initBotConversation() {

    if (this.status >= 400) {
        alert(this.statusText);
        return;
    }

    const jsonWebToken = this.response;
    const tokenPayload = JSON.parse(atob(jsonWebToken.split('.')[1]));

    const user = {
        id: tokenPayload.userId,
        name: tokenPayload.userName,
        locale: tokenPayload.locale
    };

    let domain = undefined;

    if (tokenPayload.directLineURI) {
        domain = "https://" + tokenPayload.directLineURI + "/v3/directline";
    }

    let location = undefined;

    if (tokenPayload.location) {
        location = tokenPayload.location;
    }

    var botConnection = window.WebChat.createDirectLine({
        token: tokenPayload.connectorToken,
        domain: domain
    });

    const styleOptions = {
        botAvatarImage: 'https://docs.microsoft.com/en-us/azure/bot-service/v4sdk/media/logo_bot.svg?view=azure-bot-service-4.0',
        botAvatarInitials: 'Bot',
        userAvatarInitials: 'You',
        hideSendBox: false,
        backgroundColor: '#F8F8F8'
    };

    const store = window.WebChat.createStore({}, function(store) {
        return function(next) {
            return function(action) {

                if (action.type === 'DIRECT_LINE/CONNECT_FULFILLED') {

                    setTimeout(() => {

                        store.dispatch({
                            type: 'DIRECT_LINE/POST_ACTIVITY',
                            meta: { method: 'keyboard' },
                            payload: {
                                activity: {
                                    type: "event",
                                    name: "InitConversation",
                                    from: { id: user.id, name: user.name },
                                    locale: user.locale,
                                    value: {
                                        jsonWebToken: jsonWebToken
                                    }
                                }
                            }
                        });

                    }, 1000); // Delay fixes startup error
                }

                else if (
                    action.type === 'DIRECT_LINE/INCOMING_ACTIVITY' &&
                    action.payload &&
                    action.payload.activity &&
                    action.payload.activity.type === "event" &&
                    action.payload.activity.name === "ShareLocationEvent"
                ) {

                    getUserLocation(function (location) {
                        store.dispatch({
                            type: 'WEB_CHAT/SEND_POST_BACK',
                            payload: { value: JSON.stringify(location) }
                        });
                    });
                }

                else if (
                    action.type === 'DIRECT_LINE/INCOMING_ACTIVITY' &&
                    action.payload &&
                    action.payload.activity &&
                    action.payload.activity.type === "event" &&
                    action.payload.activity.name === "IntakeXmlEvent" &&
                    action.payload.activity.value &&
                    action.payload.activity.value.xml
                ) {
                    showXmlDownload(action.payload.activity.value.xml, action.payload.activity.value.fileName);
                }

                else if (
                    action.type === 'DIRECT_LINE/INCOMING_ACTIVITY' &&
                    action.payload &&
                    action.payload.activity &&
                    action.payload.activity.type === "message" &&
                    typeof action.payload.activity.text === "string" &&
                    action.payload.activity.text.indexOf("<Intake>") !== -1
                ) {
                    var t = action.payload.activity.text;
                    var start = t.indexOf("<?xml");
                    if (start === -1) { start = t.indexOf("<Intake>"); }
                    var end = t.indexOf("</Intake>");
                    if (start !== -1 && end !== -1) {
                        var xmlText = t.substring(start, end + "</Intake>".length);
                        var idMatch = xmlText.match(/<ConversationId>([^<]*)<\/ConversationId>/);
                        showXmlDownload(xmlText, "intake-" + (idMatch ? idMatch[1] : "chat") + ".xml");
                    }
                }

                return next(action);
            }
        }
    });

    const webchatOptions = {
        directLine: botConnection,
        styleOptions: styleOptions,
        store: store,
        userID: user.id,
        username: user.name,
        locale: user.locale
    };

    startChat(user, webchatOptions);
}

function startChat(user, webchatOptions) {
    const botContainer = document.getElementById('webchat');
    window.WebChat.renderWebChat(webchatOptions, botContainer);
}

// Shows a "Download XML" button when the bot sends the finished intake.
function showXmlDownload(xml, fileName) {
    const name = String(fileName || "intake.xml").replace(/[^A-Za-z0-9._-]/g, "_");
    const url = URL.createObjectURL(new Blob([xml], { type: "application/xml" }));
    let link = document.getElementById("xml-download");
    if (!link) {
        link = document.createElement("a");
        link.id = "xml-download";
        link.style.cssText = "position:fixed;top:12px;right:12px;z-index:1000;padding:10px 16px;background:#0063B1;color:#fff;border-radius:6px;font:14px sans-serif;text-decoration:none;box-shadow:0 2px 6px rgba(0,0,0,.2)";
        document.body.appendChild(link);
    } else if (link.href) {
        URL.revokeObjectURL(link.href);
    }
    link.href = url;
    link.download = name;
    link.textContent = "Download XML";
}