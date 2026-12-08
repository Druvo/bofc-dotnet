using System.Net;
using BofcBackend.Api.Common;
using BofcBackend.Api.Common.Constants;
using BofcBackend.Api.Features.MiniGame.Models;
using Microsoft.AspNetCore.Mvc;

namespace BofcBackend.Api.Features.MiniGame;

/// <summary>The dashboard's Keepy-Uppy mini game. Any signed-in player (the fallback policy)
/// can submit their own runs and read the leaderboard.</summary>
[ApiController]
[Route("mini-game")]
public class GameScoreController(GameScoreService service) : ControllerBase
{
    [HttpPost("scores")]
    public async Task<IActionResult> Submit([FromBody] SubmitGameScoreRequest request)
    {
        var result = await service.SubmitAsync(request);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.CreateOk, result);
    }

    [HttpGet("leaderboard")]
    public async Task<IActionResult> GetLeaderboard([FromQuery] string? period)
    {
        var board = await service.GetLeaderboardAsync(period);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.FetchOk, board);
    }
}
